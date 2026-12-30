/** The native runtime, phoneme data and voice recordings are published together upstream. */
export const AUDIO_CPP_RELEASE_REPOSITORY = "pingdotgg/audio.cpp";
export const AUDIO_CPP_VERSION = "t3-2026.12.19-signed";

export type AudioCppRuntime = {
  readonly filename: string;
  readonly url: string;
  readonly size: number;
  readonly sha256: string;
  /** The real library file inside the archive, not a version symlink. */
  readonly library: string;
  /** The session backend the build accelerates; every build can also run on the CPU. */
  readonly backend: "metal" | "vulkan" | "cpu";
  /** The oldest glibc the build loads on, from the versions its symbols require. */
  readonly minimumGlibc?: string;
};

const runtime = (
  name: string,
  size: number,
  sha256: string,
  library: string,
  backend: AudioCppRuntime["backend"],
  minimumGlibc?: string,
): AudioCppRuntime => {
  const filename = `audio-${AUDIO_CPP_VERSION}-lib-${name}`;
  return {
    filename,
    url: `https://github.com/${AUDIO_CPP_RELEASE_REPOSITORY}/releases/download/${AUDIO_CPP_VERSION}/${filename}`,
    size,
    sha256,
    library,
    backend,
    ...(minimumGlibc ? { minimumGlibc } : {}),
  };
};

// Linux and Windows load Vulkan as a plugin and otherwise run on the CPU. Intel Macs build
// without Metal, as upstream's do.
export const RUNTIMES: Readonly<Record<string, AudioCppRuntime>> = {
  "darwin-arm64": runtime(
    "macos-arm64-metal.tar.gz",
    18_911_249,
    "37d9ae87c67f36c4953d1cd61ad9c0d75b9ef2c978c25a30303fb82a891c42a0",
    "libs/libaudiocpp.0.1.0.dylib",
    "metal",
  ),
  "darwin-x64": runtime(
    "macos-x64-cpu.tar.gz",
    20_226_509,
    "5fe651ea41a827906f181dad289c32455d5c1abf5f6292c62aa0503efa573be3",
    "libs/libaudiocpp.0.1.0.dylib",
    "cpu",
  ),
  "linux-x64": runtime(
    "linux-x64-vulkan.tar.gz",
    53_106_969,
    "f8d7a4c78de278fa972f20e9056ed42f5195620c138c7e347cc058024913d1ab",
    "libs/libaudiocpp.so.0.1.0",
    "vulkan",
    "2.28",
  ),
  "linux-arm64": runtime(
    "linux-arm64-vulkan.tar.gz",
    45_222_107,
    "6915591a52fdad26d7cb1facb307100fce97343d9bac8bff3ec729920437914e",
    "libs/libaudiocpp.so.0.1.0",
    "vulkan",
    "2.28",
  ),
  "win32-arm64": runtime(
    "windows-arm64-vulkan.zip",
    38_489_593,
    "a72813d7d403afcc16a5124189c2be02a59f80734dc8c103a76b0b892548f677",
    "libs/audiocpp.dll",
    "vulkan",
  ),
  "win32-x64": runtime(
    "windows-x64-vulkan.zip",
    37_905_668,
    "06cef7c5902f52ff06cc27a8cd58a42aa149fa12db14c97520d3b5f5e90cc715",
    "libs/audiocpp.dll",
    "vulkan",
  ),
};

/** eSpeak-ng's phoneme tables and dictionaries, for Kokoro, Piper, Kitten TTS, and Inflect. */
export const AUDIO_CPP_ESPEAK_DATA = {
  filename: `audio-${AUDIO_CPP_VERSION}-espeak-ng-data.bin`,
  url: `https://github.com/${AUDIO_CPP_RELEASE_REPOSITORY}/releases/download/${AUDIO_CPP_VERSION}/audio-${AUDIO_CPP_VERSION}-espeak-ng-data.bin`,
  size: 18_383_744,
  sha256: "8cefee629855d41581b709e660a88692aa989403dbc8b94fb6a6d9ae1d5dafa8",
};

export const audioCppRuntime = (platform: string, architecture: string) =>
  RUNTIMES[`${platform}-${architecture}`];

// LibriTTS-R recordings (CC BY 4.0), for models that imitate a speaker instead of naming voices.
const VOICE_CLIP_RELEASE = "t3-2026.11.17";
const voiceClip = (id: string, name: string, size: number, sha256: string, text: string) => {
  const filename = `audio-${VOICE_CLIP_RELEASE}-voice-${id}.wav`;
  return {
    id,
    name,
    clip: {
      file: {
        id: AUDIO_CPP_RELEASE_REPOSITORY,
        revision: VOICE_CLIP_RELEASE,
        filename,
        url: `https://github.com/${AUDIO_CPP_RELEASE_REPOSITORY}/releases/download/${VOICE_CLIP_RELEASE}/${filename}`,
        size,
        sha256,
      },
      text,
    },
  };
};
export const AUDIO_CPP_CLIP_VOICES = [
  voiceClip(
    "female-1",
    "Female 1",
    339_918,
    "f7dd6a3e1bb24b54c47aab237c88d9eb7d883c4c6ae4d3f8a1e64b1bbbc33392",
    "As yet, they had been unable to attempt any fancy riding with their ponies, owing to the rugged nature of the country through which they had been journeying.",
  ),
  voiceClip(
    "male-1",
    "Male 1",
    403_278,
    "aeb2b5c256c2511ee25a3d6f4a01f6a0f91bb9d31bb2f836bd49c11f69582432",
    "The heavy, lumpy sea strained her cordage, her timbers creaked, and she labored painfully in the trough of the sea.",
  ),
  voiceClip(
    "female-2",
    "Female 2",
    443_598,
    "5943b56b205a11fbf7118cb044554633ef915f7f823c271a2bb6cc769443ed80",
    "So soon as the growth of the child had rendered him fitted for it, he had brought him out on the stage, that is, he had produced him in front of the van.",
  ),
  voiceClip(
    "male-2",
    "Male 2",
    391_758,
    "0c4e4efa6120dfa1391e968e8fe63207d3499159bf8bc523aa98a259f07ab884",
    "The Reverend Mr. North, in this cool atmosphere, seemed to recover himself, and conversation progressed with some sprightliness.",
  ),
];
