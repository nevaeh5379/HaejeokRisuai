export interface GroupSpeakerCandidate {
  id: string;
  name: string;
  talkness: number;
  index: number;
}

export interface GroupSpeakerOrderInput {
  candidates: readonly GroupSpeakerCandidate[];
  lastMessage?: string;
  lastSpeakerId?: string;
  preserveOrder?: boolean;
}

export interface GroupSpeakerRandomSource {
  random(): number;
  shuffle<T>(items: readonly T[]): T[];
}

const defaultRandomSource: GroupSpeakerRandomSource = {
  random: Math.random,
  shuffle<T>(items: readonly T[]): T[] {
    const result: T[] = [...items];
    for (let index = result.length - 1; index > 0; index--) {
      const target = Math.floor(Math.random() * (index + 1));
      const temp = result[index];
      result[index] = result[target];
      result[target] = temp;
    }
    return result;
  },
};

const WORD_SPLIT_REGEX = /\n| /g;

function words(data: string | undefined): string[] {
  if (!data) return [];
  return data
    .split(WORD_SPLIT_REGEX)
    .map((word) => word.toLocaleLowerCase());
}

function matchSpeakersByWords(
  candidates: readonly GroupSpeakerCandidate[],
  input: string,
): GroupSpeakerCandidate[] {
  const matched: GroupSpeakerCandidate[] = [];
  if (!input) return matched;

  const candidateWordSets = new Map<GroupSpeakerCandidate, Set<string>>();
  for (const candidate of candidates) {
    candidateWordSets.set(candidate, new Set(words(candidate.name)));
  }

  for (const word of words(input)) {
    for (const candidate of candidates) {
      if (candidateWordSets.get(candidate)?.has(word)) {
        matched.push(candidate);
        break;
      }
    }
  }
  return matched;
}

function orderGroupSpeakers(
  candidates: readonly GroupSpeakerCandidate[],
  input = "",
  randomSource: GroupSpeakerRandomSource = defaultRandomSource,
): GroupSpeakerCandidate[] {
  const order: GroupSpeakerCandidate[] = [];
  const selectedIds = new Set<string>();

  for (const candidate of matchSpeakersByWords(candidates, input)) {
    order.push(candidate);
    selectedIds.add(candidate.id);
  }

  for (const candidate of randomSource.shuffle(candidates)) {
    if (selectedIds.has(candidate.id)) continue;
    if (candidate.talkness >= randomSource.random()) {
      order.push(candidate);
      selectedIds.add(candidate.id);
    }
  }

  while (order.length === 0 && candidates.length > 0) {
    order.push(
      candidates[Math.floor(randomSource.random() * candidates.length)],
    );
  }

  return order;
}

function selectGroupGenerationOrder(
  input: GroupSpeakerOrderInput,
  randomSource: GroupSpeakerRandomSource = defaultRandomSource,
): GroupSpeakerCandidate[] {
  const active = input.candidates.filter(
    (candidate) => candidate.talkness > 0,
  );
  if (input.preserveOrder) return [...active];
  return orderGroupSpeakers(active, input.lastMessage, randomSource).filter(
    (candidate) => candidate.id !== input.lastSpeakerId,
  );
}

export { orderGroupSpeakers, selectGroupGenerationOrder };