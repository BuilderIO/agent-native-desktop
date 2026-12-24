import { composite, ImageProblem, prepare, resizeCodex } from "./pixels.ts";

// This process owns the decoded buffers for exactly one edit. It never sees a
// provider, credential, prompt or file path. The parent closes it on every exit.
export function runPixelWorker() {
  if (!process.send) throw new Error("Missing image channel");
  const send = process.send.bind(process);
  let input: ReturnType<typeof prepare> | undefined;
  process.on("message", (message: { image: string; mask: string } | Uint8Array) => {
    try {
      if (message instanceof Uint8Array) {
        if (!input) throw new ImageProblem("invalid_image");
        const generated = resizeCodex(message, input.source.width, input.source.height);
        send({ image: composite(input, generated) });
      } else {
        if (input) throw new ImageProblem("invalid_image");
        input = prepare(message.image, message.mask);
        send({ image: input.image, mask: input.mask });
      }
    } catch (error) {
      send({ error: error instanceof ImageProblem ? error.code : "failed" });
    }
  });
}
