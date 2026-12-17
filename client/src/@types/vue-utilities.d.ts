import type { ComponentPublicInstance } from 'vue';

declare module 'vue' {
  interface ComponentCustomProperties {
    /** Adds the prompt-service dialog to this component's element (see prompt-service). */
    $promptAttach(): ComponentPublicInstance;
  }
}
