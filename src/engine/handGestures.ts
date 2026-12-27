import { BoneTransformData, HandGestureId } from '../types/studio';

export interface HandGesturePreset {
  id: HandGestureId;
  label: string;
  /** Curl values (degrees) for each finger [proximal, distal]. Positive curls inward toward palm. */
  fingers: {
    Thumb: [number, number];
    Index: [number, number];
    Middle: [number, number];
    Ring: [number, number];
    Pinky: [number, number];
  };
  /** Optional lateral spread (degrees) for each finger */
  spread?: Partial<Record<'Thumb' | 'Index' | 'Middle' | 'Ring' | 'Pinky', number>>;
}

export const HAND_GESTURES: HandGesturePreset[] = [
  {
    id: 'relaxed',
    label: 'Relaxed',
    fingers: {
      Thumb: [14, 16],
      Index: [18, 22],
      Middle: [24, 28],
      Ring: [30, 34],
      Pinky: [36, 40],
    },
  },
  {
    id: 'open',
    label: 'Open Palm',
    fingers: {
      Thumb: [-8, 0],
      Index: [-4, 0],
      Middle: [-2, 0],
      Ring: [-2, 0],
      Pinky: [-4, 0],
    },
    spread: { Thumb: -20, Index: 12, Middle: 3, Ring: -5, Pinky: -14 },
  },
  {
    id: 'fist',
    label: 'Fist',
    fingers: {
      Thumb: [48, 52],
      Index: [85, 88],
      Middle: [88, 92],
      Ring: [90, 92],
      Pinky: [92, 95],
    },
  },
  {
    id: 'point',
    label: 'Point',
    fingers: {
      Thumb: [36, 38],
      Index: [-6, 0],
      Middle: [86, 88],
      Ring: [88, 90],
      Pinky: [90, 92],
    },
  },
  {
    id: 'wave',
    label: 'Wave',
    fingers: {
      Thumb: [-10, -4],
      Index: [-8, -2],
      Middle: [-6, -2],
      Ring: [-6, -2],
      Pinky: [-8, -2],
    },
    spread: { Thumb: -22, Index: 15, Middle: 4, Ring: -5, Pinky: -15 },
  },
  {
    id: 'thumbsUp',
    label: 'Thumbs Up',
    fingers: {
      Thumb: [-38, -10],
      Index: [88, 90],
      Middle: [90, 92],
      Ring: [90, 92],
      Pinky: [92, 94],
    },
    spread: { Thumb: -16 },
  },
  {
    id: 'victory',
    label: 'Victory',
    fingers: {
      Thumb: [42, 46],
      Index: [-6, 0],
      Middle: [-6, 0],
      Ring: [88, 90],
      Pinky: [90, 92],
    },
    spread: { Index: 14, Middle: -12 },
  },
  {
    id: 'pinch',
    label: 'Pinch',
    fingers: {
      Thumb: [42, 34],
      Index: [52, 62],
      Middle: [28, 32],
      Ring: [36, 40],
      Pinky: [42, 44],
    },
  },
];

export const FINGER_NAMES = ['Thumb', 'Index', 'Middle', 'Ring', 'Pinky'] as const;

/**
 * Generates concrete bone rotation overrides for Left, Right, or Both hands
 * matching our procedural humanoid finger bone naming convention:
 *   `{Left|Right}{Thumb|Index|Middle|Ring|Pinky}{1|2}`
 */
export function buildHandGesturePoses(
  gestureId: HandGestureId,
  hand: 'left' | 'right' | 'both',
): Record<string, BoneTransformData> {
  const preset = HAND_GESTURES.find((g) => g.id === gestureId) ?? HAND_GESTURES[0];
  const out: Record<string, BoneTransformData> = {};
  const sides: Array<'Left' | 'Right'> =
    hand === 'left' ? ['Left'] : hand === 'right' ? ['Right'] : ['Left', 'Right'];

  for (const side of sides) {
    // Anatomical Left is at +X; palm faces -X (curl around -Z brings (0,-1,0) -> (-1,0,0) inward).
    // Anatomical Right is at -X; palm faces +X (curl around +Z brings (0,-1,0) -> (+1,0,0) inward).
    const curlSign = side === 'Left' ? -1 : 1;
    // Verified symmetric on procedural rig: both Left and Right hands place Index toward +Z and Pinky toward -Z.
    const thumbSpreadSign = side === 'Left' ? -1 : 1;

    for (const finger of FINGER_NAMES) {
      const [c1, c2] = preset.fingers[finger];
      const sp = preset.spread?.[finger] ?? 0;

      if (finger === 'Thumb') {
        out[`${side}${finger}1`] = {
          rotation: {
            x: c1 * 0.65,
            y: thumbSpreadSign * (sp * 0.5 + 8),
            z: curlSign * c1 * 0.55,
          },
        };
        out[`${side}${finger}2`] = {
          rotation: {
            x: c2 * 0.45,
            y: 0,
            z: curlSign * c2 * 0.5,
          },
        };
      } else {
        // Negative X rotation moves (0,-1,0) toward +Z (toward Index/Thumb); positive toward -Z (Pinky)
        out[`${side}${finger}1`] = {
          rotation: {
            x: -sp * 0.85,
            y: 0,
            z: curlSign * c1,
          },
        };
        out[`${side}${finger}2`] = {
          rotation: {
            x: 0,
            y: 0,
            z: curlSign * c2,
          },
        };
      }
    }
  }

  return out;
}

export function isFingerBoneName(name: string): boolean {
  return /^(Left|Right)(Thumb|Index|Middle|Ring|Pinky)[12]$/.test(name);
}
