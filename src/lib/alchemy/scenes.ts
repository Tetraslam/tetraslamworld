/**
 * Scientific lenses, bench tools and the 12 canonical alchemy scenes.
 *
 * Scene metadata mirrors the authoritative catalog: titles, subtitles,
 * default lenses, ambient temperature (deci-Kelvin), sun intensity (0..100)
 * and gravity (100 = 1 g) are kept in sync with the engine presets.
 */

export type LensId = 0 | 1 | 2 | 3 | 4 | 5;

export interface LensSpec {
  id: LensId;
  slug: string;
  name: string;
  short: string;
  description: string;
  shortcut: string;
}

export const LENSES: readonly LensSpec[] = [
  {
    id: 0,
    slug: "natural",
    name: "natural",
    short: "natural",
    description: "the bench as it sits. true colors, nothing applied.",
    shortcut: "F1",
  },
  {
    id: 1,
    slug: "thermal-ir",
    name: "thermal ir",
    short: "thermal",
    description:
      "surface heat read as blackbody glow, cool blues through white-hot.",
    shortcut: "F2",
  },
  {
    id: 2,
    slug: "pressure-flow",
    name: "pressure & flow",
    short: "pressure",
    description:
      "packed cells light up and fluids show where they are being pushed.",
    shortcut: "F3",
  },
  {
    id: 3,
    slug: "optics-radiance",
    name: "optics & radiance",
    short: "optics",
    description: "light as it travels: rays, caustics, and prism dispersion.",
    shortcut: "F4",
  },
  {
    id: 4,
    slug: "electric-potential",
    name: "electric potential",
    short: "electric",
    description: "charge buildup and the paths current wants to take.",
    shortcut: "F5",
  },
  {
    id: 5,
    slug: "living-ecology",
    name: "living ecology",
    short: "ecology",
    description: "oxygen, growth, and the small things quietly breathing.",
    shortcut: "F6",
  },
];

export type ToolId =
  | "pour"
  | "fill"
  | "spray"
  | "erase"
  | "heat"
  | "cool"
  | "arc"
  | "vortex"
  | "pipette";

export interface ToolSpec {
  id: ToolId;
  label: string;
  key: string;
  hint: string;
  engineMode: number | null;
}

export const TOOLS: readonly ToolSpec[] = [
  {
    id: "pour",
    label: "pour",
    key: "B",
    hint: "drag to pour the selected material. shift+b switches to fill.",
    engineMode: 0,
  },
  {
    id: "fill",
    label: "fill",
    key: "Shift+B",
    hint: "air-only pour. paints only into empty cells.",
    engineMode: 1,
  },
  {
    id: "spray",
    label: "spray",
    key: "S",
    hint: "scatter a fine burst of the selected material.",
    engineMode: 2,
  },
  {
    id: "erase",
    label: "erase",
    key: "E",
    hint: "remove material under the brush, leaving empty air.",
    engineMode: 3,
  },
  {
    id: "heat",
    label: "heat",
    key: "H",
    hint: "warm the cells under the brush by about 400 K.",
    engineMode: 4,
  },
  {
    id: "cool",
    label: "cool",
    key: "C",
    hint: "chill the cells under the brush by about 300 K.",
    engineMode: 5,
  },
  {
    id: "arc",
    label: "arc",
    key: "A",
    hint: "inject voltage and strike an arc from the brush.",
    engineMode: 6,
  },
  {
    id: "vortex",
    label: "vortex",
    key: "V",
    hint: "push gas and fluid along a swirling vortex.",
    engineMode: 7,
  },
  {
    id: "pipette",
    label: "pipette",
    key: "I",
    hint: "sample the material under the cursor. also on right-click.",
    engineMode: null,
  },
];

export interface SceneSpec {
  id: number;
  slug: string;
  title: string;
  subtitle: string;
  defaultLens: LensId;
  recommendedMat: number;
  seed: number;
  hint: string;
  ambientTemp: number;
  sunIntensity: number;
  gravityY: number;
}

export const SCENES: readonly SceneSpec[] = [
  {
    id: 0,
    slug: "alchemists-crucible",
    title: "alchemist's crucible",
    subtitle: "retort, prism, arc coil, and mossy pond in one living vessel",
    defaultLens: 0,
    recommendedMat: 17,
    seed: 0xa1c40001,
    hint: "pour water on the crucible brim or nudge the prism",
    ambientTemp: 2950,
    sunIntensity: 45,
    gravityY: 100,
  },
  {
    id: 1,
    slug: "optical-prism-cathedral",
    title: "optical prism cathedral",
    subtitle:
      "white lasers split through tilted prisms onto phosphor and tinder",
    defaultLens: 3,
    recommendedMat: 99,
    seed: 0xa1c40002,
    hint: "tilt a prism into the laser path to split the beam",
    ambientTemp: 2950,
    sunIntensity: 10,
    gravityY: 100,
  },
  {
    id: 2,
    slug: "tesla-foundry",
    title: "tesla foundry",
    subtitle:
      "battery towers, branching spark gaps, tungsten lamp, and brine electrolysis",
    defaultLens: 4,
    recommendedMat: 49,
    seed: 0xa1c40003,
    hint: "drop a wire across the spark gaps and crank the coil",
    ambientTemp: 2950,
    sunIntensity: 20,
    gravityY: 100,
  },
  {
    id: 3,
    slug: "botanical-terrarium",
    title: "botanical terrarium",
    subtitle:
      "sunlit glass atrium with roots, vines, coral basin, fireflies, and rain",
    defaultLens: 0,
    recommendedMat: 85,
    seed: 0xa1c40004,
    hint: "plant a seed by the pond and let the rain fill it",
    ambientTemp: 2990,
    sunIntensity: 75,
    gravityY: 100,
  },
  {
    id: 4,
    slug: "volcanic-caldera-glacier",
    title: "volcanic caldera & glacier",
    subtitle:
      "magma waterfall meeting glacial ice and a liquid nitrogen cistern",
    defaultLens: 1,
    recommendedMat: 18,
    seed: 0xa1c40005,
    hint: "pour water onto the lava shelf or crack the ice wall",
    ambientTemp: 2950,
    sunIntensity: 25,
    gravityY: 100,
  },
  {
    id: 5,
    slug: "pyrotechnic-clockwork",
    title: "pyrotechnic clockwork",
    subtitle:
      "timed fuse routing through gunpowder, thermite, nitro flasks, and mortars",
    defaultLens: 0,
    recommendedMat: 65,
    seed: 0xa1c40006,
    hint: "light one fuse end and step back to watch the chain",
    ambientTemp: 2950,
    sunIntensity: 10,
    gravityY: 100,
  },
  {
    id: 6,
    slug: "acid-alkahest-lab",
    title: "acid & alkahest lab",
    subtitle:
      "gold acid retorts, base neutralizer cascade, alkahest cavern, and transmutation",
    defaultLens: 0,
    recommendedMat: 75,
    seed: 0xa1c40007,
    hint: "drip acid onto the gold retort and stir the cascade",
    ambientTemp: 2950,
    sunIntensity: 20,
    gravityY: 100,
  },
  {
    id: 7,
    slug: "fluid-strata-siphon",
    title: "fluid strata & siphon",
    subtitle:
      "six density-sorted liquids, buoyant gas balloons, and a powered siphon loop",
    defaultLens: 2,
    recommendedMat: 13,
    seed: 0xa1c40008,
    hint: "open the siphon valve and watch the layers re-sort",
    ambientTemp: 2950,
    sunIntensity: 25,
    gravityY: 100,
  },
  {
    id: 8,
    slug: "laser-furnace",
    title: "laser furnace",
    subtitle:
      "twin focused thermal beams melting sand and iron into a cooling mold",
    defaultLens: 1,
    recommendedMat: 1,
    seed: 0xa1c40009,
    hint: "slide the lens to aim both beams at the cooling mold",
    ambientTemp: 3050,
    sunIntensity: 35,
    gravityY: 100,
  },
  {
    id: 9,
    slug: "cryo-superconductor-ring",
    title: "cryo-superconductor ring",
    subtitle:
      "liquid nitrogen cooled superconducting loop with quench heater and magnetic sorter",
    defaultLens: 4,
    recommendedMat: 54,
    seed: 0xa1c4000a,
    hint: "cool the ring with nitrogen, then tap the quench heater",
    ambientTemp: 2500,
    sunIntensity: 30,
    gravityY: 100,
  },
  {
    id: 10,
    slug: "fungal-cavern",
    title: "fungal cavern",
    subtitle:
      "underground timber beams, termites, glowing fungus caps, spores, and fireflies",
    defaultLens: 5,
    recommendedMat: 94,
    seed: 0xa1c4000b,
    hint: "plant spores near the beams and watch the caps glow",
    ambientTemp: 2800,
    sunIntensity: 15,
    gravityY: 100,
  },
  {
    id: 11,
    slug: "blank-vessel",
    title: "blank vessel",
    subtitle:
      "clean framed specimen vessel with stone bedrock floor for freeform work",
    defaultLens: 0,
    recommendedMat: 37,
    seed: 0xa1c4000c,
    hint: "pick any material and pour it onto the stone floor",
    ambientTemp: 2950,
    sunIntensity: 50,
    gravityY: 100,
  },
];

/**
 * Scene lookup with a safe fallback. Non-integer, negative, NaN or out-of-range
 * ids resolve to scene 0 so UI callers never receive undefined.
 */
export function getScene(id: number): SceneSpec {
  if (Number.isInteger(id) && id >= 0 && id < SCENES.length) {
    return SCENES[id];
  }
  return SCENES[0];
}
