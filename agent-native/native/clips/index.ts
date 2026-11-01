/** The companion presents its popover for a registered Clips deep link. */
export interface ClipsPlatform {
  openExternal(url: string, options: { activate: false }): Promise<void>;
}
export class ClipsCompanion {
  private readonly platform: ClipsPlatform;
  constructor(platform: ClipsPlatform) {
    this.platform = platform;
  }
  open(): Promise<void> {
    return this.platform.openExternal("clips://open", { activate: false });
  }
}
