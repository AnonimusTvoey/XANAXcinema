import type { SkipInterval } from "./types";

/**
 * Skip-segment resolver ("the script" that decides where intro/outro
 * are). Collects timing candidates from every independent source,
 * verifies each against the ACTUAL stream duration, and picks the
 * most trustworthy segment per kind (op / recap / ed):
 *
 *  1. AniSkip (anime, duration-scaled from its reference cut) — 0.92
 *  2. IntroDB (community DB, SponsorBlock-style segment database) — 0.85
 *  3. Embedded MKV chapters with titles ("Opening"/"Эндинг"…) — 0.8
 *  4. Chapter-position heuristic (untitled chapters) — 0.4
 *
 * Candidates from a different cut than our stream (reference duration
 * off by >10% and >20s) are discarded instead of placing a button at
 * wrong timestamps. Overlapping candidates from independent sources
 * corroborate each other (confidence bonus).
 */
export type SkipKind = "op" | "ed" | "recap";

export interface SkipCandidate {
  kind: SkipKind;
  start: number;
  end: number;
  source: "aniskip" | "introdb" | "chapters-title" | "chapters-heuristic" | "provider";
  confidence: number;
  /** Reference cut duration these timings belong to (AniSkip). */
  refDuration?: number;
}

function normalizeCandidate(c: SkipCandidate, streamDuration: number): SkipCandidate | null {
  if (!Number.isFinite(c.start) || !Number.isFinite(c.end) || c.end <= c.start) return null;
  let { start, end } = c;
  const ref = c.refDuration && c.refDuration > 0 ? c.refDuration : 0;
  if (ref > 0 && streamDuration > 0) {
    const ratio = streamDuration / ref;
    if (ratio >= 0.9 && ratio <= 1.1) {
      start *= ratio;
      end *= ratio;
    } else if (Math.abs(streamDuration - ref) > 20) {
      return null; // different cut: scaling would misplace the button
    }
  }
  if (streamDuration > 0) {
    if (start >= streamDuration) return null;
    end = Math.min(end, streamDuration);
  }
  const len = end - start;
  if (len < 3 || len > 900) return null;
  if (streamDuration > 0) {
    if (c.kind === "op" && start > streamDuration * 0.5) return null;
    if (c.kind === "recap" && start > streamDuration * 0.35) return null;
    if (c.kind === "ed" && start < streamDuration * 0.5) return null;
  }
  return { ...c, start, end };
}

function overlaps(a: SkipCandidate, b: SkipCandidate): boolean {
  const overlap = Math.min(a.end, b.end) - Math.max(a.start, b.start);
  if (overlap > 0) return true;
  const ca = (a.start + a.end) / 2;
  const cb = (b.start + b.end) / 2;
  return Math.abs(ca - cb) < 45;
}

/** Pick at most one segment per kind: highest (confidence + cross-source
    corroboration) wins; overlapping losers are suppressed. */
export function resolveSkipIntervals(
  candidates: SkipCandidate[],
  streamDuration: number,
): SkipInterval[] {
  const normalized = candidates
    .map((c) => normalizeCandidate(c, streamDuration))
    .filter((c): c is SkipCandidate => c !== null);
  const winners: SkipInterval[] = [];
  for (const kind of ["op", "recap", "ed"] as SkipKind[]) {
    const pool = normalized.filter((c) => c.kind === kind);
    if (!pool.length) continue;
    const scored = pool
      .map((c) => {
        let support = 0;
        for (const o of pool) {
          if (o === c || o.source === c.source) continue;
          if (overlaps(c, o)) support += 0.06;
        }
        return { c, score: c.confidence + support };
      })
      .sort((a, b) => b.score - a.score);
    const best = scored[0].c;
    winners.push({ kind: best.kind, start: best.start, end: best.end });
  }
  return winners.sort((a, b) => a.start - b.start);
}

/**
 * Skip ranges from embedded MKV chapters. Titled chapters win
 * ("Opening"/"Опенинг"/"Ending"…). When titles are useless (numbered
 * chapters — most fansub rips), fall back to a conservative positional
 * heuristic: OP = a 25–240s segment in the first quarter (first, or
 * right after a short cold open) followed by a long body segment;
 * ED = a 25–300s segment in the final stretch reaching the file end
 * (or a short credits tail).
 */
export function deriveChapterCandidates(
  chapters: { time: number; title: string }[],
  duration: number,
): SkipCandidate[] {
  if (!chapters.length || duration <= 0) return [];
  const segs = chapters
    .map((c, i) => ({
      start: c.time,
      end: chapters[i + 1]?.time ?? duration,
      title: c.title.toLowerCase(),
    }))
    .filter((s) => s.end > s.start);
  const titled: SkipCandidate[] = [];
  for (const s of segs) {
    if (/(opening|intro|опенинг|интро|заставк)/.test(s.title)) {
      titled.push({ kind: "op", start: s.start, end: s.end, source: "chapters-title", confidence: 0.8 });
    } else if (/(ending|эндинг|концовк|финальн)/.test(s.title)) {
      titled.push({ kind: "ed", start: s.start, end: s.end, source: "chapters-title", confidence: 0.8 });
    }
  }
  if (titled.length) return titled;
  if (segs.length < 3) return [];
  const out: SkipCandidate[] = [];
  for (let i = 0; i < segs.length; i += 1) {
    const s = segs[i];
    const len = s.end - s.start;
    const next = segs[i + 1];
    const prevLen = i > 0 ? segs[i - 1].end - segs[i - 1].start : 0;
    if (
      s.start <= duration * 0.25 &&
      len >= 25 &&
      len <= 240 &&
      next &&
      next.end - next.start >= 300 &&
      (i === 0 || prevLen <= 180)
    ) {
      out.push({ kind: "op", start: s.start, end: s.end, source: "chapters-heuristic", confidence: 0.4 });
      break;
    }
  }
  for (let i = segs.length - 1; i >= 0; i -= 1) {
    const s = segs[i];
    const len = s.end - s.start;
    const next = segs[i + 1];
    if (
      s.start >= duration * 0.7 &&
      len >= 25 &&
      len <= 300 &&
      (s.end >= duration - 20 || (next !== undefined && next.end - next.start <= 180))
    ) {
      out.push({ kind: "ed", start: s.start, end: s.end, source: "chapters-heuristic", confidence: 0.4 });
      break;
    }
  }
  return out;
}
