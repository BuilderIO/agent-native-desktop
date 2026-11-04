import { IconMicrophone, IconSparkles, IconArrowRight } from "@tabler/icons-react";

/** Measured sample, compared with an explicitly labelled fixed typing benchmark. */
export function VoicePracticeResult({ wordsPerMinute }: { wordsPerMinute: number | null }) {
  const reference = 50;
  const maximum = Math.max(reference, wordsPerMinute ?? 0);
  return (
    <div className="voice-result">
      <h1>That’s your voice.</h1>
      <p className="voice-result__intro">A thought, already written.</p>
      <div className="voice-result__comparison">
        <IconArrowRight className="voice-result__connector" aria-hidden="true" stroke={1.2} />
        <div className="voice-result__bars">
          <div className="voice-result__measure">
            <span>Typing reference</span>
            <div className="voice-result__bar" style={{ width: `${(reference / maximum) * 100}%` }}>
              {reference} words/min
            </div>
          </div>
          <div className="voice-result__measure">
            <span>Your voice</span>
            <div
              className="voice-result__bar voice-result__bar--voice"
              style={{ width: `${((wordsPerMinute ?? reference) / maximum) * 100}%` }}
            >
              {wordsPerMinute === null ? "Sample recorded" : `${wordsPerMinute} words/min`}
            </div>
          </div>
        </div>
        <div className="voice-result__speed" role="status">
          <div className="voice-result__art" aria-hidden="true">
            <IconMicrophone stroke={1.4} />
            <IconSparkles stroke={1.4} />
          </div>
          {wordsPerMinute === null ? (
            <>
              <strong>You did it.</strong>
              <p>Try a longer sentence to measure your speaking speed.</p>
            </>
          ) : (
            <>
              <strong>
                {(wordsPerMinute / reference).toFixed(1)} × <em>the pace.</em>
              </strong>
              <p>compared with the typing reference</p>
            </>
          )}
        </div>
      </div>
      <p className="voice-result__disclosure">
        Your sample is measured on this Mac. Typing reference: 50 words/min.
      </p>
    </div>
  );
}
