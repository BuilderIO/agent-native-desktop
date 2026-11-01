/** Consume a short-lived stream ID issued for the exact target tab by the worker. */
export function captureTabStream(
  streamId: string,
  media: Pick<MediaDevices, "getUserMedia"> = navigator.mediaDevices,
): Promise<MediaStream> {
  if (!streamId) throw new Error("The browser did not provide a tab capture stream.");
  const constraints = {
    audio: false,
    video: { mandatory: { chromeMediaSource: "tab", chromeMediaSourceId: streamId } },
  };
  return media.getUserMedia(constraints as unknown as MediaStreamConstraints);
}
