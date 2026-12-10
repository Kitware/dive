import { createApp, type App, type ComponentPublicInstance } from 'vue';
import type { createVuetify } from 'vuetify';
import vMousetrap from 'dive-common/vue-utilities/v-mousetrap';
import Prompt from './Prompt.vue';

type VuetifyInstance = ReturnType<typeof createVuetify>;

interface PromptParams {
  title: string;
  text: string | string[];
  positiveButton?: string;
  negativeButton?: string;
  confirm?: boolean;
}

class PromptService {
  private pending: Promise<unknown> = Promise.resolve();

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private component: any;

  private mountEl: HTMLElement;

  /** The prompt is its own small app, sharing the main app's Vuetify instance. */
  constructor(vuetify: VuetifyInstance) {
    this.mountEl = document.createElement('div');
    const app = createApp(Prompt);
    app.use(vuetify);
    app.use(vMousetrap);
    this.component = app.mount(this.mountEl);
  }

  set(
    title: string,
    text: string | string[],
    positiveButton: string,
    negativeButton: string,
    confirm: boolean,
    resolve: (value: boolean) => unknown,
  ): void {
    this.component.title = title;
    this.component.text = text;
    this.component.positiveButton = positiveButton;
    this.component.negativeButton = negativeButton;
    this.component.confirm = confirm;
    this.component.functions.resolve = resolve;
    this.component.show = true;
  }

  show({
    title,
    text,
    positiveButton = 'Confirm',
    negativeButton = 'Cancel',
    confirm = false,
  }: PromptParams): Promise<boolean> {
    const next = this.pending.then(() => new Promise<boolean>((resolve) => {
      this.set(title, text, positiveButton, negativeButton, confirm, resolve);
    }));
    // Job failures can arrive while another prompt is open. Show them in order.
    this.pending = next.catch(() => undefined);
    return next;
  }

  visible(): boolean {
    return this.component.show;
  }

  invisible(): boolean {
    return !this.component.show;
  }

  hide(): void {
    this.component.show = false;
  }

  mount(element: HTMLElement): void {
    element.appendChild(this.mountEl);
  }
}

// in vue 3 should use provide/inject with symbol
let promptService: PromptService;

export function usePrompt() {
  // in vue 3 should use inject instead of singleton
  const prompt = (params: PromptParams) => promptService.show(params);
  const visible = () => promptService.visible();
  const invisible = () => promptService.invisible();
  const hide = () => promptService.hide();

  return {
    prompt, visible, invisible, hide,
  };
}

export default function promptServicePlugin(vuetify: VuetifyInstance) {
  return {
    install(app: App) {
      // in vue 3 should use provide instead of singleton
      promptService = new PromptService(vuetify);

      // eslint-disable-next-line no-param-reassign
      app.config.globalProperties.$promptAttach = function promptAttach(
        this: ComponentPublicInstance,
      ) {
        if (promptService) {
          promptService.mount(this.$el as HTMLElement);
        }
        return this;
      };
    },
  };
}
