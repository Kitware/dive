/**
 * Desktop stand-in for `@girder/components/src` (aliased in electron.vite.config.ts).
 *
 * Desktop never talks to Girder, but shared code reaches GWC: today only
 * JobConfigFilterTranscodeDialog, which renders GirderFileManager and lazily loads
 * the web Girder client (a RestClient) on web only.
 * The stub keeps GWC out of the desktop bundle. Importing anything else from GWC
 * in code desktop loads fails the build, which is the point: add it here only if
 * desktop never renders it.
 */
import { defineComponent } from 'vue';

export const GirderFileManager = defineComponent({
  name: 'GirderFileManager',
  render: () => null,
});

/** Never used on desktop: only constructed by platform/web-girder/plugins/girder. */
export class RestClient {
  token: string | null = null;
}
