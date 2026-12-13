import {
  buildSecondaryAlignment,
  createSecondaryAlignmentMemoizer,
  createSecondaryLineResolverForBody,
  type AlignableMainSegment,
  type ReadySecondarySubtitle,
  type SecondaryAlignment,
  type SecondaryLineResolver,
  type SecondaryLineSource
} from "@biliscript/core/subtitle/alignment";
import { clipState, state } from "@biliscript/reader/core/state";
import type { SubtitleBodyItem } from "@biliscript/reader/core/state";

export {
  buildSecondaryAlignment,
  createSecondaryAlignmentMemoizer,
  createSecondaryLineResolverForBody,
  type AlignableMainSegment,
  type ReadySecondarySubtitle,
  type SecondaryAlignment,
  type SecondaryLineResolver,
  type SecondaryLineSource
};

const memoizedAlignmentForBody = createSecondaryAlignmentMemoizer();

export function secondaryAlignmentFor(body: SubtitleBodyItem[]): SecondaryAlignment {
  return memoizedAlignmentForBody(body);
}

export function getReadySecondarySubtitle(): ReadySecondarySubtitle | null {
  const slot = clipState.secondarySubtitle;
  if (!slot || slot.state !== "ready") {
    return null;
  }
  const body = slot.body;
  if (!Array.isArray(body) || body.length === 0) {
    return null;
  }
  return {
    id: slot.id,
    url: slot.url,
    body
  };
}

export function secondaryContentFor(main: AlignableMainSegment): string | null {
  if (!state.settings.bilingualSubtitles) {
    return null;
  }
  const ready = getReadySecondarySubtitle();
  if (!ready) {
    return null;
  }
  return secondaryAlignmentFor(ready.body).query(main);
}

export function createReadySecondaryLineResolver(): SecondaryLineResolver | undefined {
  const ready = getReadySecondarySubtitle();
  if (!ready) {
    return undefined;
  }
  return createSecondaryLineResolverForBody(ready.body, (items) =>
    memoizedAlignmentForBody(items)
  );
}

export function createSecondaryLineResolver(): SecondaryLineResolver | undefined {
  if (!state.settings.bilingualSubtitles) {
    return undefined;
  }
  return (item) =>
    secondaryContentFor({
      from: Number(item?.from ?? 0) || 0,
      to: Number(item?.to ?? 0) || 0
    });
}
