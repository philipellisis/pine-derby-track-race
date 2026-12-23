/**
 * Data model for an Awana Grand Prix event.
 *
 * Everything the app knows lives in one EventData object which is saved to disk
 * (by the Electron main process) after every change.
 */

export type DivisionId = 'tt' | 'sparks';

export const DIVISION_IDS: DivisionId[] = ['tt', 'sparks'];

export interface Racer {
  id: string;
  division: DivisionId;
  carNumber: number;
  name: string;
  /** Free text, e.g. club or grade. Optional. */
  note?: string;
  createdAt: number;
}

/** Result for one lane of one heat. */
export interface LaneResult {
  /** Finishing place (1 = first). Null when the lane was empty or the car did not finish. */
  place: number | null;
  /** Did not finish / did not race. Scores as last place (points = number of lanes). */
  dnf?: boolean;
  /** Elapsed time in seconds, when it came from the timer. */
  time?: number | null;
}

export interface HeatResult {
  lanes: LaneResult[];
  source: 'manual' | 'timer';
  recordedAt: number;
}

export interface Heat {
  id: string;
  /** Racer id for each lane (index 0 = lane 1 = timer lane A). Null = empty lane. */
  lanes: (string | null)[];
  result: HeatResult | null;
}

export type StageKind = 'main' | 'tiebreak' | 'final';

export interface Stage {
  id: string;
  kind: StageKind;
  /** For tiebreak stages: the stage whose tie this breaks. */
  parentId?: string;
  label: string;
  racerIds: string[];
  heats: Heat[];
  /** How many times each car runs in each lane (main and final stages). */
  passes: number;
  createdAt: number;
}

export interface DivisionSettings {
  name: string;
  /** Lanes on the track (4 for T&T, 3 for Sparks). */
  lanes: number;
  /** Name shown for each lane, e.g. 1 2 3 4 or Red Blue Green Yellow. Colour names tint the lane. */
  laneLabels: string[];
  /** Use the serial timer to record results. */
  useTimer: boolean;
  /** Number of trophy places. Ties that affect these places get a tiebreaker heat. */
  awardPlaces: number;
  /**
   * Target number of heats for automatic mode: the number of passes whose heat count comes
   * closest to this is used. (Named minHeats for compatibility with saved files.)
   */
  minHeats: number;
  /** Automatic mode never uses more heats than this (unless one pass already needs more). */
  maxHeats: number;
  /** 0 = automatic, otherwise force this many passes through all lanes. */
  passesOverride: number;
}

export interface DivisionState {
  settings: DivisionSettings;
  stages: Stage[];
  /** The winners-heat size the user asked for, while a cutoff tie is being broken. */
  pendingFinal: { count: number; passes: number } | null;
  /** Heat the race screen is showing (null = first heat without a result). */
  selectedHeatId: string | null;
  /**
   * Racer ids in the order the schedule uses, after the group was shuffled (so families who
   * registered together are spread out). Null = car-number order.
   */
  racerOrder: string[] | null;
}

export type LineEnding = 'CR' | 'CRLF' | 'LF' | 'NONE';

export interface TimerSettings {
  lastPort: string | null;
  baudRate: number;
  lineEnding: LineEnding;
  /** Send MG / Mx before each heat so empty lanes are ignored by the timer. */
  maskEmptyLanes: boolean;
  /** Save timer results straight away instead of waiting for "Accept". */
  autoAccept: boolean;
  /** Ask the timer for the start switch position (RG) between races, to show the gate status. */
  pollGate: boolean;
}

export interface EventData {
  schemaVersion: 1;
  eventName: string;
  racers: Racer[];
  divisions: Record<DivisionId, DivisionState>;
  timer: TimerSettings;
  updatedAt: number;
}

export const DEFAULT_DIVISION_SETTINGS: Record<DivisionId, DivisionSettings> = {
  tt: {
    name: 'T&T',
    lanes: 4,
    laneLabels: ['1', '2', '3', '4'],
    useTimer: true,
    awardPlaces: 3,
    minHeats: 20,
    maxHeats: 40,
    passesOverride: 0,
  },
  sparks: {
    name: 'Sparks',
    lanes: 3,
    laneLabels: ['1', '2', '3'],
    useTimer: false,
    awardPlaces: 3,
    minHeats: 20,
    maxHeats: 40,
    passesOverride: 0,
  },
};

export function createEmptyEvent(): EventData {
  const division = (id: DivisionId): DivisionState => ({
    settings: { ...DEFAULT_DIVISION_SETTINGS[id], laneLabels: [...DEFAULT_DIVISION_SETTINGS[id].laneLabels] },
    stages: [],
    pendingFinal: null,
    selectedHeatId: null,
    racerOrder: null,
  });
  return {
    schemaVersion: 1,
    eventName: `Awana Grand Prix ${new Date().getFullYear()}`,
    racers: [],
    divisions: { tt: division('tt'), sparks: division('sparks') },
    timer: {
      lastPort: null,
      baudRate: 9600,
      lineEnding: 'CR',
      maskEmptyLanes: true,
      autoAccept: false,
      pollGate: true,
    },
    updatedAt: Date.now(),
  };
}

/** Fill in anything missing from an older or hand-edited save file. */
export function normalizeEvent(raw: unknown): EventData {
  const base = createEmptyEvent();
  if (!raw || typeof raw !== 'object') {
    return base;
  }
  const data = raw as Partial<EventData>;
  const divisions = { ...base.divisions };
  for (const id of DIVISION_IDS) {
    const d = data.divisions?.[id];
    if (d) {
      divisions[id] = {
        settings: fixLaneLabels({ ...base.divisions[id].settings, ...d.settings }),
        stages: Array.isArray(d.stages) ? d.stages : [],
        pendingFinal: d.pendingFinal ?? null,
        selectedHeatId: d.selectedHeatId ?? null,
        racerOrder: Array.isArray(d.racerOrder) ? d.racerOrder.filter((x): x is string => typeof x === 'string') : null,
      };
    }
  }
  return {
    schemaVersion: 1,
    eventName: typeof data.eventName === 'string' ? data.eventName : base.eventName,
    racers: Array.isArray(data.racers) ? data.racers : [],
    divisions,
    timer: { ...base.timer, ...data.timer },
    updatedAt: typeof data.updatedAt === 'number' ? data.updatedAt : Date.now(),
  };
}

function fixLaneLabels(s: DivisionSettings): DivisionSettings {
  const labels = Array.isArray(s.laneLabels) ? s.laneLabels.map(String) : [];
  while (labels.length < s.lanes) {
    labels.push(String(labels.length + 1));
  }
  return { ...s, laneLabels: labels.slice(0, s.lanes) };
}

export function laneLetter(laneIndex: number): string {
  return String.fromCharCode(65 + laneIndex);
}

let idCounter = 0;
export function newId(prefix: string): string {
  idCounter = (idCounter + 1) % 1_000_000;
  return `${prefix}_${Date.now().toString(36)}${idCounter.toString(36)}${Math.random().toString(36).slice(2, 7)}`;
}
