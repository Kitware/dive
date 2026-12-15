/** Shared desktop IPC types for VIAME add-on management. */
export interface ViameAddon {
  name: string;
  description: string;
  url: string;
  requires: string[];
  marker: string;
  /** MD5 of the archive the catalog currently lists; empty when it lists none. */
  md5: string;
  /** 'update available' needs a record of the installed archive, which DIVE keeps from its own installs. */
  status: 'installed' | 'update available' | 'not installed' | 'unknown';
}
export interface AddonInstallRequest {
  name: string;
  archive?: string;
}
export interface AddonJob {
  name: string;
  installDir: string;
  running: boolean;
  log: string;
  error?: string;
  phase?: 'download' | 'verify' | 'install' | 'elevation' | 'complete';
  downloadProgress?: number;
  downloadBytes?: number;
  downloadTotalBytes?: number;
  installProgress?: number;
  localArchive?: boolean;
  elevated?: boolean;
  canCancel?: boolean;
  cancelRequested?: boolean;
  cancelled?: boolean;
}
export interface AddonCatalog {
  installDir: string;
  addons: ViameAddon[];
  /** The latest catalog on GitHub, or the one bundled with the VIAME installation. */
  catalogSource: 'online' | 'bundled';
  catalogNotice?: string;
  installerAvailable: boolean;
  readOnly: boolean;
  job: AddonJob | null;
}
