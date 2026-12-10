import {
  AppContext, createVNode, render,
} from 'vue';
import geo, { GeoEvent } from 'geojs';
import { MediaController } from '../../components/annotators/mediaControllerType';

interface WidgetPosition {
  x: number;
  y: number;
}

export interface DOMWidget {
  canvas: () => HTMLElement;
  isInViewport: () => boolean;
  position: (pos: WidgetPosition) => void;
  toolTip: boolean; // Tooltip enabled or disabled
  toolTipOffset: {x: number; y: number}; // Offset from Cursor Position
  lastMousePos: WidgetPosition; //Last Mouse position for zooming adjustments
}

/**
 * UILayer provides a way to add Reactive VUE DOM Widgets to GeoJS
 * Each widget is rendered on its own into a GeoJS DOM widget, outside the parent
 * component tree, so it can't rely on parent elements for reactivity.
 * Reactive properties for these components will need to be passed in as Refs and
 * dereferenced inside of the Vue component to properly update.
 * Pass the app's context so the widget gets the app's plugins (Vuetify, directives).
 */
export default class UILayer {
  annotator: MediaController;

  widgets: Record<string, DOMWidget>;

  /** Elements a widget component was rendered into, for unmountWidgets. */
  widgetElements: HTMLElement[] = [];

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  uiLayer: any;

  constructor(annotator: MediaController) {
    this.annotator = annotator;
    this.widgets = {};
    this.uiLayer = this.annotator.geoViewerRef.value.createLayer('ui');
    this.uiLayer.geoOn(geo.event.mousemove, this.updateToolTipPositions);
    this.uiLayer.geoOn(geo.event.zoom, this.zoomToolTipPosition);
  }

  updateWidgetToolTipPosition(mousePos: WidgetPosition, widget: DOMWidget) {
    const tipOffset = widget.toolTipOffset;
    const newOffset = this.uiLayer.map().gcsToDisplay(mousePos);
    const finalOffset = this.uiLayer.map().displayToGcs(
      {
        x: newOffset.x + tipOffset.x, y: newOffset.y + tipOffset.y,
      },
    );
    widget.position(finalOffset);
  }

  zoomToolTipPosition = () => {
    Object.keys(this.widgets).forEach((name) => {
      if (this.widgets[name].toolTip) {
        const mousePos = this.widgets[name].lastMousePos;
        this.updateWidgetToolTipPosition(mousePos, this.widgets[name]);
      }
    });
  };

  updateToolTipPositions = (evt: GeoEvent) => {
    const mousePos = evt.geo;
    Object.keys(this.widgets).forEach((name) => {
      if (this.widgets[name].toolTip) {
        this.updateWidgetToolTipPosition(mousePos, this.widgets[name]);
        this.widgets[name].lastMousePos = mousePos;
      }
    });
  };

  addDOMWidget(
    name: string,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    component: any,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    props: any,
    position = { x: 0, y: 0 },
    appContext: AppContext | null = null,
  ) {
    const widget: DOMWidget = this.uiLayer.createWidget('dom', { position });
    widget.canvas().setAttribute('id', name);
    const parent = widget.canvas();
    const div = document.createElement('div');
    const element = parent.appendChild(div);
    const vnode = createVNode(component, props);
    vnode.appContext = appContext;
    render(vnode, element);
    this.widgetElements.push(element);
    widget.toolTipOffset = position;
    widget.toolTip = false;
    widget.lastMousePos = position;
    this.widgets[name] = widget;
    return widget;
  }

  /** Unmount every widget component, so its watchers and refs are released. */
  unmountWidgets() {
    this.widgetElements.forEach((element) => render(null, element));
    this.widgetElements = [];
  }

  // Toggle named widget toolTip On or Off
  setToolTipWidget(name: string, on: boolean) {
    if (this.widgets[name]) {
      this.widgets[name].toolTip = on;
    }
  }
}
