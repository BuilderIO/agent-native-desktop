/** Tauri registers clips:// and handles clips://open, including cold starts. */
export interface ClipsPlatform {
  openExternal(url: string): Promise<void>;
}
export class ClipsCompanion {
  private readonly platform: ClipsPlatform;
  constructor(platform: ClipsPlatform) {
    this.platform = platform;
  }
  open(): Promise<void> {
    return this.platform.openExternal("clips://open");
  }
}
