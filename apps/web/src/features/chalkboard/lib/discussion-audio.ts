// 44-byte valid silent PCM WAV (1 sample at 8kHz mono 8-bit) for synchronous autoplay priming.
const SILENT_WAV_DATA_URI =
  "data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEARKwAAIhYAQACABAAZGF0YQAAAAA=";

let primedAudioElement: HTMLAudioElement | null = null;
let hasPrimed = false;

export function primeBrowserAudio(): void {
  if (typeof window === "undefined") return;
  if (typeof navigator !== "undefined" && navigator.userActivation?.isActive === false) return;

  try {
    if (typeof window.speechSynthesis !== "undefined") {
      if (window.speechSynthesis.paused) {
        window.speechSynthesis.resume();
      }
      window.speechSynthesis.getVoices();
    }
  } catch {
    // Browser speech synthesis may be unavailable in restricted environments.
  }

  if (hasPrimed || typeof Audio === "undefined") return;
  try {
    if (!primedAudioElement) {
      primedAudioElement = new Audio();
      primedAudioElement.preload = "auto";
    }
    primedAudioElement.src = SILENT_WAV_DATA_URI;
    primedAudioElement.volume = 0;
    const playPromise = primedAudioElement.play();
    hasPrimed = true;
    if (playPromise && typeof playPromise.catch === "function") {
      void playPromise.catch(() => {
        hasPrimed = false;
      });
    }
  } catch {
    hasPrimed = false;
  }
}

export function resetBrowserAudioPrimingForTests(): void {
  primedAudioElement = null;
  hasPrimed = false;
}

export function takeDiscussionSpeechSegment(
  pendingText: string,
  options: { flushAll?: boolean } = {},
): { sealed: string; pending: string } {
  if (options.flushAll) {
    return {
      sealed: pendingText.trim(),
      pending: "",
    };
  }
  let boundary = -1;
  for (let index = 0; index < pendingText.length; index += 1) {
    if (/[。！？!?；;\n]/u.test(pendingText[index] ?? "")) boundary = index;
  }
  if (boundary < 0) return { sealed: "", pending: pendingText };
  return {
    sealed: pendingText.slice(0, boundary + 1).trim(),
    pending: pendingText.slice(boundary + 1),
  };
}
