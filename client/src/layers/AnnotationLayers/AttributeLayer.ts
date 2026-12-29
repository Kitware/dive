/* eslint-disable prefer-destructuring */
import type { Attribute } from 'vue-media-annotator/use/AttributeTypes';
import { StringKeyObject } from 'vue-media-annotator/BaseAnnotation';
import { RectBounds } from 'vue-media-annotator/utils';
import * as d3 from 'd3';
import { TypeStyling } from '../../StyleManager';
import BaseLayer, { BaseLayerParams, LayerStyle } from '../BaseLayer';
import { FrameDataTrack } from '../LayerTypes';

export interface AttributeTextData {
  selected: boolean;
  editing: boolean | string;
  color: string;
  fontSize: string | undefined;
  text: string;
  textAlign: string;
  x: number;
  y: number;
  offsetY?: number;
  offsetX?: number;
}

export type FormatTextRow = (
  annotation: FrameDataTrack,
  renderAttr: Attribute[],
  user: string,
  typeStyling: TypeStyling,
  autoColorIndex: ((data: string | number | boolean) => string)[],
  ) => AttributeTextData[] | null;

interface AttributeLayerParams {
  formatter?: FormatTextRow;
}

const lineHeight = 15;

export function getAttributeValue(
  annotation: FrameDataTrack,
  attr: Attribute,
  user: string,
): string | number | boolean | undefined {
  const { name } = attr;
  if (attr.belongs === 'detection') {
    if (annotation.features?.attributes) {
      const { attributes } = annotation.features;
      if (attr.user && user && attributes.userAttributes?.[user]) {
        return (attributes.userAttributes[user] as StringKeyObject)[name] as string | boolean | number;
      }
      return attributes[name] as string | boolean | number;
    }
  }
  if (attr.belongs === 'track') {
    const { attributes } = annotation.track;
    if (attributes) {
      if (attr.user && user && attributes.userAttributes?.[user]) {
        return (attributes.userAttributes[user] as StringKeyObject)[name] as string | boolean | number;
      }
      return attributes[name] as string | boolean | number;
    }
  }
  return undefined;
}

/** Shown in place of a length that an edit to the head/tail line has cleared. */
export const STALE_LENGTH_TEXT = 'line moved, re-run measurement';

/**
 * Moving a measured head/tail line clears the detection's length and flags the
 * measurement stale (Track.setFeature). Say so where the length was drawn,
 * instead of the label silently disappearing. Deleting the line also flags it
 * stale, but then there is nothing left to measure.
 */
export function getDisplayedAttributeValue(
  annotation: FrameDataTrack,
  attr: Attribute,
  user: string,
): string | number | boolean | undefined {
  const value = getAttributeValue(annotation, attr, user);
  if (value !== undefined && value !== null && value !== '') {
    return value;
  }
  if (attr.belongs === 'detection' && attr.name === 'length') {
    const stale = annotation.features?.attributes?.measurement_stale;
    const hasLine = annotation.features?.geometry?.features
      .some(({ geometry }) => geometry.type === 'LineString');
    if (hasLine && (stale === true || stale === 'true')) {
      return STALE_LENGTH_TEXT;
    }
  }
  return value;
}

export function isEmptyAttributeValue(value: string | number | boolean | undefined): boolean {
  return value === undefined || value === null || value === '';
}

// function to calculate x,y as well as bounds based on render settings
export function calculateAttributeArea(baseBounds: RectBounds, renderSettings: Attribute['render'], renderIndex: number, renderAttrLength: number) {
  // Calculate X Position
  if (renderSettings && renderSettings.layout === 'vertical') {
    const trackWidth = baseBounds[2] - baseBounds[0];
    const widthType = renderSettings.displayWidth.type;
    let width = renderSettings.displayWidth.val; //px is the type so the width is this
    if (widthType === '%') {
      width = trackWidth * 0.01 * renderSettings.displayWidth.val;
    }
    // calculate center position for point
    const displayX = baseBounds[2] + 0.5 * width;
    const valueX = displayX;
    // Calcualte Y Position
    const trackHeight = baseBounds[3] - baseBounds[1];
    const heightType = renderSettings.displayHeight.type;
    let height = renderSettings.displayHeight.val; // px is the height
    if (heightType === 'auto') { //The height is auto calculated based on length of attributes being rendered
      height = (trackHeight / renderAttrLength);
    }
    if (heightType === '%') {
      height = trackHeight * 0.01 * renderSettings.displayHeight.val;
    }
    const displayHeight = baseBounds[1] + (height * renderIndex) + height * (1 / 3);
    const valueHeight = baseBounds[1] + (height * renderIndex) + height * (2 / 3);

    // [x1, y1, x2, y2] as (left, top), (bottom, right)
    const newBounds: RectBounds = [baseBounds[2], baseBounds[1] + (height * renderIndex), baseBounds[2] + width, baseBounds[1] + (height * renderIndex) + height];

    return {
      displayX, displayHeight, valueX, valueHeight, newBounds,
    };
  }
  if (renderSettings && renderSettings.layout === 'horizontal') {
    // DisplayName: DisplayValue in a corner either inside or outside the box
    // The height it determined by the number of attributes in the list
    const anchor = [baseBounds[2], baseBounds[3]]; //SE corner
    if (renderSettings.corner === 'SW') {
      anchor[0] = baseBounds[0];
    }
    if (renderSettings.corner === 'NW') {
      anchor[0] = baseBounds[0];
      anchor[1] = baseBounds[1];
    }

    const displayX = anchor[0];
    const valueX = anchor[0];
    const displayHeight = anchor[1];
    const valueHeight = displayHeight;
    const offsetY = (lineHeight * (renderIndex));
    return {
      displayX, displayHeight, valueX, valueHeight, offsetY, newBounds: [0, 0, 0, 0] as RectBounds,
    };
  }
  return {
    displayX: 0, displayHeight: 0, valueX: 0, valueHeight: 0, offsetY: 0, newBounds: [0, 0, 0, 0] as RectBounds,
  };
}

/**
 * @param track - standard frameDataTrack info
 * @param maxPairs - maximum number of lines to show
 * @param lineHeight - height of each text line
 * @returns value or null.  null indicates that the text should not be displayed.
 */
function defaultFormatter(
  annotation: FrameDataTrack,
  renderAttr: Attribute[],
  user: string,
  typeStyling: TypeStyling,
  autoColorIndex: ((data: string | number | boolean) => string)[],
): AttributeTextData[] | null {
  if (annotation.features && annotation.features.bounds) {
    const { bounds } = annotation.features;
    const arr: AttributeTextData[] = [];
    // figure out the attributes we are displaying:
    const renderFiltered = renderAttr.filter((item) => {
      if (item.render) {
        if (!item.render.typeFilter.includes('all')) {
          return item.render.typeFilter.includes(annotation.styleType[0]);
        }
        if (item.render.selected && !annotation.selected) {
          return false;
        }
        if (item.render.typeFilter.includes('all')) {
          return true;
        }
      }
      return false;
    });

    const visibleAttributes = renderFiltered.filter((item) => {
      if (!item.render) {
        return false;
      }
      if ((item.render.hideEmpty ?? true) && isEmptyAttributeValue(getDisplayedAttributeValue(annotation, item, user))) {
        return false;
      }
      return true;
    });

    for (let i = 0; i < visibleAttributes.length; i += 1) {
      const currentRender = visibleAttributes[i].render;
      if (currentRender !== undefined) {
        const { displayName } = currentRender;
        let value = getDisplayedAttributeValue(annotation, visibleAttributes[i], user);
        if (value === undefined) {
          value = '';
        }

        const {
          displayX, displayHeight, valueX, valueHeight, offsetY,
        } = calculateAttributeArea(bounds, currentRender, i, visibleAttributes.length);

        const displayColor = currentRender.displayColor === 'auto' ? visibleAttributes[i].color : currentRender.displayColor;
        const { displayTextSize } = currentRender;
        arr.push({
          selected: annotation.selected,
          editing: annotation.editing,
          color: displayColor || 'white',
          text: displayHeight === valueHeight ? `${displayName} : ` : displayName,
          fontSize: displayTextSize === -1 ? undefined : `${displayTextSize}px`,
          x: displayX,
          y: displayHeight,
          textAlign: displayHeight === valueHeight ? 'end' : 'center',
          offsetY,
          offsetX: displayHeight === valueHeight ? 20 : 0,
        });
        const attrIndex = renderAttr.indexOf(visibleAttributes[i]);
        const valueColor = autoColorIndex[attrIndex](value);
        const { valueTextSize } = currentRender;
        arr.push({
          selected: annotation.selected,
          editing: annotation.editing,
          color: valueColor || 'white',
          text: value.toString(),
          fontSize: valueTextSize === -1 ? undefined : `${valueTextSize}px`,
          x: valueX,
          y: valueHeight,
          textAlign: displayHeight === valueHeight ? 'start' : 'center',
          offsetX: displayHeight === valueHeight ? 20 : 0,
          offsetY,
        });
      }
    }
    return arr;
  }
  return null;
}

export default class AttributeLayer extends BaseLayer<AttributeTextData> {
  formatter: FormatTextRow;

  renderAttributes: Attribute[];

  autoColorIndex: ((data: string | number | boolean) => string)[];

  user: string;

  constructor(params: BaseLayerParams & AttributeLayerParams) {
    super(params);
    this.formatter = defaultFormatter;
    this.renderAttributes = [];
    this.autoColorIndex = [];
    this.user = '';
  }

  initialize() {
    const layer = this.annotator.geoViewerRef.value.createLayer('feature', {
      features: ['text'],
    });
    this.featureLayer = layer
      .createFeature('text')
      .text((data: AttributeTextData) => data.text)
      .position((data: AttributeTextData) => this.transformXY(data));
    super.initialize();
  }

  updateRenderAttributes(attributes: Attribute[], user: string) {
    this.renderAttributes = attributes;
    this.autoColorIndex = [];
    // We create the color formatter for the render attributesW
    this.renderAttributes.forEach((item) => {
      if (item.datatype === 'text') {
        this.autoColorIndex.push((data: string | number | boolean) => {
          if (item.valueColors && Object.keys(item.valueColors).length) {
            return item.valueColors[data as string] || item.color || 'white';
          }
          return item.color || 'white';
        });
      } else if (item.datatype === 'number') {
        this.autoColorIndex.push((data: string | number | boolean) => {
          // Check that data is number and 2 colors for gradient
          if (typeof data === 'number' && item.valueColors && Object.keys(item.valueColors).length > 1) {
            const colorArr = Object.entries(item.valueColors as Record<number, string>)
              .map(([key, val]) => ({ key: parseFloat(key), val }));
            colorArr.sort((a, b) => a.key - b.key);

            const colorNums = colorArr.map((map) => map.key);
            const colorVals = colorArr.map((map) => map.val);
            const colorScale = d3.scaleLinear<string, number>()
              .domain(colorNums)
              .range(colorVals);
            return (data !== undefined && colorScale(data as number)?.toString()) || item.color || 'white';
          }
          return item.color || 'white';
        });
      }
    });
    this.user = user;
  }

  formatData(frameData: FrameDataTrack[]) {
    const arr = [] as AttributeTextData[];
    const typeStyling = this.typeStyling.value;
    frameData.forEach((track: FrameDataTrack) => {
      const formatted = this.formatter(track, this.renderAttributes, this.user, typeStyling, this.autoColorIndex);
      if (formatted !== null) {
        arr.push(...formatted);
      }
    });
    return arr;
  }

  redraw() {
    this.featureLayer.data(this.formattedData).draw();
    return null;
  }

  disable() {
    this.featureLayer.data([]).draw();
  }

  createStyle(): LayerStyle<AttributeTextData> {
    const baseStyle = super.createStyle();
    return {
      ...baseStyle,
      offset: (data) => ({
        x: data.offsetX || 0,
        y: data.offsetY || 0,
      }),
      textAlign: (data) => data.textAlign,
      color: (data) => data.color,
      fontSize: (data) => data.fontSize,
      textBaseline: 'top',
      textScaled: (data) => (data.fontSize ? 0 : undefined),
    };
  }
}
