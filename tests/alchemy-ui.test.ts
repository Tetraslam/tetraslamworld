// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { createElement, useState } from "react";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vitest";
import { LensLegendStrip } from "@/app/alchemy/components/lens-legend";
import { MicroscopeProbe } from "@/app/alchemy/components/microscope-probe";
import {
  clampDialValue,
  RotaryDial,
  stepDialValue,
} from "@/app/alchemy/components/rotary-dial";
import { SpecimenTray } from "@/app/alchemy/components/specimen-tray";
import { CommandMenu } from "@/components/command-menu";
import {
  decodeInspectBuffer,
  formatBytes,
  formatChecksumHex,
  formatLightRgb,
  formatMass,
  formatPressureKpa,
  formatTempPair,
  formatVoltage,
  type InspectReading,
} from "@/lib/alchemy/format";
import {
  DEFAULT_HOTBAR_IDS,
  getMaterial,
  getMaterialsByFamily,
  MATERIAL_FAMILIES,
  MATERIALS,
  type MaterialFamilyId,
  scoreMaterialMatch,
  searchMaterials,
} from "@/lib/alchemy/materials";
import { getScene, LENSES, SCENES, TOOLS } from "@/lib/alchemy/scenes";

const harness = vi.hoisted(() => ({
  pathname: "/",
  push: vi.fn(),
  track: vi.fn(),
  openBooking: vi.fn(),
  openSignIn: vi.fn(),
  openUserProfile: vi.fn(),
  signOut: vi.fn(() => Promise.resolve()),
}));

vi.mock("next/navigation", () => ({
  usePathname: () => harness.pathname,
  useRouter: () => ({ push: harness.push }),
}));

vi.mock("@clerk/nextjs", () => ({
  useUser: () => ({ user: null, isLoaded: true }),
  useClerk: () => ({
    openSignIn: harness.openSignIn,
    openUserProfile: harness.openUserProfile,
    signOut: harness.signOut,
  }),
}));

vi.mock("@vercel/analytics", () => ({ track: harness.track }));

vi.mock("@/lib/booking", () => ({ openBooking: harness.openBooking }));

class ResizeObserverStub {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

beforeAll(() => {
  vi.stubGlobal("ResizeObserver", ResizeObserverStub);
  Object.defineProperty(Element.prototype, "scrollIntoView", {
    configurable: true,
    writable: true,
    value: vi.fn(),
  });
});

afterAll(() => {
  vi.unstubAllGlobals();
  Reflect.deleteProperty(Element.prototype, "scrollIntoView");
});

beforeEach(() => {
  harness.pathname = "/";
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  harness.pathname = "/";
  document.documentElement.removeAttribute("data-disable-single-key-nav");
  for (const node of document.querySelectorAll(
    "[data-disable-single-key-nav]",
  )) {
    node.remove();
  }
  if (document.activeElement instanceof HTMLElement) {
    document.activeElement.blur();
  }
});

describe("material catalog", () => {
  test("exposes 121 consecutively indexed materials", () => {
    expect(MATERIALS).toHaveLength(121);
    MATERIALS.forEach((mat, index) => {
      expect(mat.id).toBe(index);
    });
  });

  test("has ten families of twelve non-air members each", () => {
    expect(MATERIAL_FAMILIES).toHaveLength(10);
    const partition: number[] = [];
    for (const family of MATERIAL_FAMILIES) {
      const members = getMaterialsByFamily(family.id);
      expect(members).toHaveLength(12);
      expect(family.count).toBe(12);
      for (const mat of members) {
        expect(mat.id).not.toBe(0);
        expect(mat.family).toBe(family.id);
        expect(mat.familyName).toBe(family.name);
        partition.push(mat.id);
      }
    }
    expect(partition.sort((a, b) => a - b)).toEqual(
      Array.from({ length: 120 }, (_, index) => index + 1),
    );
  });

  test("keeps family ids, family slugs, material names and shorts unique", () => {
    const familyIds = MATERIAL_FAMILIES.map((family) => family.id);
    const familySlugs = MATERIAL_FAMILIES.map((family) => family.slug);
    const names = MATERIALS.map((mat) => mat.name);
    const shorts = MATERIALS.map((mat) => mat.short);
    expect(new Set(familyIds).size).toBe(10);
    expect(new Set(familySlugs).size).toBe(10);
    expect(new Set(names).size).toBe(121);
    expect(new Set(shorts).size).toBe(121);
  });

  test("resolves the default hotbar to the pinned showcase materials", () => {
    expect([...DEFAULT_HOTBAR_IDS]).toEqual([
      1, 13, 17, 73, 65, 49, 103, 99, 85,
    ]);
    const resolved = DEFAULT_HOTBAR_IDS.map((id) => getMaterial(id));
    expect(resolved.map((mat) => mat.id)).toEqual([
      1, 13, 17, 73, 65, 49, 103, 99, 85,
    ]);
    expect(resolved.map((mat) => mat.name)).toEqual([
      "sand",
      "water",
      "lava",
      "acid",
      "gunpowder",
      "copper",
      "laser",
      "prism",
      "seed",
    ]);
    expect(resolved.map((mat) => mat.short)).toEqual([
      "Sand",
      "Water",
      "Lava",
      "Acid",
      "Gunpow",
      "Copper",
      "Laser",
      "Prism",
      "Seed",
    ]);
  });

  test("falls back to air for invalid material ids", () => {
    for (const invalid of [
      -1,
      999,
      Number.NaN,
      1.5,
      Number.POSITIVE_INFINITY,
    ]) {
      const mat = getMaterial(invalid);
      expect(mat).toBe(MATERIALS[0]);
      expect(mat.id).toBe(0);
      expect(mat.name).toBe("air");
      expect(mat.short).toBe("Air");
      expect(mat.symbol).toBe("AIR");
    }
    expect(getMaterial(0)).toBe(MATERIALS[0]);
    expect(getMaterial(120).id).toBe(120);
  });

  test("returns no members for an unknown family id", () => {
    expect(getMaterialsByFamily(42 as MaterialFamilyId)).toEqual([]);
  });
});

describe("scenes, lenses and tools", () => {
  test("defines twelve scenes with sequential ids, unique slugs and valid references", () => {
    expect(SCENES).toHaveLength(12);
    const slugs = new Set<string>();
    SCENES.forEach((scene, index) => {
      expect(scene.id).toBe(index);
      expect(scene.slug.length).toBeGreaterThan(0);
      slugs.add(scene.slug);
      expect(scene.defaultLens).toBeGreaterThanOrEqual(0);
      expect(scene.defaultLens).toBeLessThanOrEqual(5);
      expect(Number.isInteger(scene.recommendedMat)).toBe(true);
      expect(scene.recommendedMat).toBeGreaterThanOrEqual(1);
      expect(scene.recommendedMat).toBeLessThanOrEqual(120);
    });
    expect(slugs.size).toBe(12);
  });

  test("looks up scenes and falls back to scene zero", () => {
    expect(getScene(0)).toBe(SCENES[0]);
    expect(getScene(11)).toBe(SCENES[11]);
    for (const invalid of [-1, 12, Number.NaN, 1.5, 999]) {
      expect(getScene(invalid)).toBe(SCENES[0]);
    }
  });

  test("defines six lenses with sequential ids and unique slugs", () => {
    expect(LENSES).toHaveLength(6);
    LENSES.forEach((lens, index) => {
      expect(lens.id).toBe(index);
    });
    expect(new Set(LENSES.map((lens) => lens.slug)).size).toBe(6);
    expect(LENSES.map((lens) => lens.shortcut)).toEqual([
      "F1",
      "F2",
      "F3",
      "F4",
      "F5",
      "F6",
    ]);
  });

  test("defines the nine bench tools in order", () => {
    expect(TOOLS).toHaveLength(9);
    expect(TOOLS.map((tool) => tool.id)).toEqual([
      "pour",
      "fill",
      "spray",
      "erase",
      "heat",
      "cool",
      "arc",
      "vortex",
      "pipette",
    ]);
    expect(new Set(TOOLS.map((tool) => tool.label)).size).toBe(9);
    expect(new Set(TOOLS.map((tool) => tool.key)).size).toBe(9);
  });
});

describe("fuzzy material search", () => {
  test("matches exact numeric ids in plain and padded hex-style form", () => {
    for (const query of ["51", "#051", " 51 ", " #051 "]) {
      const results = searchMaterials(query);
      expect(results.length).toBeGreaterThan(0);
      expect(results[0].id).toBe(51);
      expect(results[0].name).toBe("gold");
      expect(results[0].symbol).toBe("AU");
    }
  });

  test("matches exact chemical symbols and short names", () => {
    const expectations: Array<[string, number]> = [
      ["au", 51],
      ["H2O", 13],
      ["LN2", 18],
      ["CO2", 29],
    ];
    for (const [query, id] of expectations) {
      const results = searchMaterials(query);
      expect(results.length).toBeGreaterThan(0);
      expect(results[0].id).toBe(id);
    }
    expect(searchMaterials("au")[0].name).toBe("gold");
    expect(searchMaterials("H2O")[0].name).toBe("water");
    expect(searchMaterials("LN2")[0].name).toBe("liquid nitrogen");
    expect(searchMaterials("CO2")[0].name).toBe("carbon dioxide");
  });

  test("matches exact short names ahead of fuzzy candidates", () => {
    const expectations: Array<[string, number, string]> = [
      ["Philos", 76, "philosopher's stone"],
      ["Merc", 16, "mercury"],
      ["IronFl", 12, "iron filings"],
    ];
    for (const [query, id, name] of expectations) {
      const results = searchMaterials(query);
      expect(results.length).toBeGreaterThan(0);
      expect(results[0].id).toBe(id);
      expect(results[0].name).toBe(name);
    }
  });

  test("ranks prefix matches with gold first for gol", () => {
    const results = searchMaterials("gol");
    expect(results.length).toBeGreaterThan(0);
    expect(results[0].id).toBe(51);
  });

  test("finds philosopher's stone via subsequence", () => {
    const results = searchMaterials("phls");
    expect(results.length).toBeGreaterThan(0);
    expect(results[0].id).toBe(76);
    expect(results[0].name).toBe("philosopher's stone");
  });

  test("restricts results to the requested family", () => {
    const optics = searchMaterials("", 8);
    expect(optics).toHaveLength(12);
    expect(optics.every((mat) => mat.family === 8 && mat.id !== 0)).toBe(true);
    expect(optics.map((mat) => mat.id)).toContain(103);

    const metalsGold = searchMaterials("gold", 4);
    expect(metalsGold.length).toBeGreaterThan(0);
    expect(metalsGold.every((mat) => mat.family === 4)).toBe(true);
    expect(metalsGold[0].id).toBe(51);

    expect(searchMaterials("water", 4)).toEqual([]);
    const liquidsWater = searchMaterials("water", 1);
    expect(liquidsWater[0].id).toBe(13);
    expect(liquidsWater.every((mat) => mat.family === 1)).toBe(true);
  });

  test("never returns air for any query or empty family listing", () => {
    const queries = [
      "",
      "   ",
      "air",
      "empty",
      "void",
      "ambient",
      "a",
      "0",
      "#000",
      "erase",
    ];
    for (const query of queries) {
      const results = searchMaterials(query);
      expect(results.every((mat) => mat.id !== 0)).toBe(true);
    }
    for (const family of MATERIAL_FAMILIES) {
      const members = getMaterialsByFamily(family.id);
      expect(members.some((mat) => mat.id === 0)).toBe(false);
    }
    const all = searchMaterials("");
    expect(all).toHaveLength(120);
    expect(all[0].id).toBe(1);
  });

  test("is case-insensitive and trims surrounding whitespace", () => {
    expect(searchMaterials("  GOLD  ")[0].id).toBe(51);
    expect(searchMaterials("  h2o ")[0].id).toBe(13);
    expect(searchMaterials("\t#051\n")[0].id).toBe(51);
    expect(searchMaterials("PHLS")[0].id).toBe(76);
  });

  test("supports multi-token queries", () => {
    const goldMetal = searchMaterials("gold metal");
    expect(goldMetal.length).toBeGreaterThan(0);
    expect(goldMetal[0].id).toBe(51);

    const ironFilings = searchMaterials("iron filings");
    expect(ironFilings[0].id).toBe(12);
    expect(ironFilings[0].name).toBe("iron filings");

    const carbonDioxide = searchMaterials("carbon dioxide");
    expect(carbonDioxide[0].id).toBe(29);

    const liquidNitrogen = searchMaterials("liquid nitrogen");
    expect(liquidNitrogen[0].id).toBe(18);

    expect(searchMaterials("sand water")).toEqual([]);
    expect(searchMaterials("zzzzzz")).toEqual([]);
  });

  test("scores empty and unrelated queries as zero", () => {
    expect(scoreMaterialMatch(getMaterial(51), "")).toBe(0);
    expect(scoreMaterialMatch(getMaterial(51), "   ")).toBe(0);
    expect(scoreMaterialMatch(getMaterial(51), "zzzzzz")).toBe(0);
    expect(scoreMaterialMatch(getMaterial(51), "gold")).toBeGreaterThan(0);
  });
});

describe("dial scale math", () => {
  test("clamps and snaps linear values to the step grid", () => {
    const scale = { min: 0, max: 100, step: 10 };
    expect(clampDialValue(47, scale)).toBe(50);
    expect(clampDialValue(43, scale)).toBe(40);
    expect(clampDialValue(4, scale)).toBe(0);
    expect(clampDialValue(5, scale)).toBe(10);
    expect(clampDialValue(150, scale)).toBe(100);
    expect(clampDialValue(-20, scale)).toBe(0);
    expect(clampDialValue(2.6, { min: 0, max: 10, step: 2 })).toBe(2);
  });

  test("handles reversed bounds, unusable steps and float noise", () => {
    expect(clampDialValue(150, { min: 100, max: 0 })).toBe(100);
    expect(clampDialValue(-5, { min: 100, max: 0 })).toBe(0);
    expect(clampDialValue(47.3, { min: 0, max: 100 })).toBeCloseTo(47.3, 10);
    expect(clampDialValue(47.3, { min: 0, max: 100, step: 0 })).toBeCloseTo(
      47.3,
      10,
    );
    expect(clampDialValue(47.3, { min: 0, max: 100, step: -2 })).toBeCloseTo(
      47.3,
      10,
    );
    expect(
      clampDialValue(47.3, { min: 0, max: 100, step: Number.NaN }),
    ).toBeCloseTo(47.3, 10);
    expect(
      clampDialValue(0.30000000000000004, { min: 0, max: 1, step: 0.1 }),
    ).toBe(0.3);
    expect(clampDialValue(25, { min: 42, max: 42, step: 5 })).toBe(42);
  });

  test("falls back to the low bound for non-finite values", () => {
    const linear = { min: 10, max: 20, step: 2 };
    expect(clampDialValue(Number.NaN, linear)).toBe(10);
    expect(clampDialValue(Number.POSITIVE_INFINITY, linear)).toBe(10);
    expect(clampDialValue(Number.NEGATIVE_INFINITY, linear)).toBe(10);
    expect(clampDialValue(Number.NaN, { min: 20, max: 10 })).toBe(10);
  });

  test("snaps to the nearest stop and forbids values between stops", () => {
    const scale = { min: 1, max: 10, stops: [1, 2, 5, 10] };
    expect(clampDialValue(3.5, scale)).toBe(2);
    expect(clampDialValue(4, scale)).toBe(5);
    expect(clampDialValue(-100, scale)).toBe(1);
    expect(clampDialValue(999, scale)).toBe(10);
    expect(clampDialValue(Number.NaN, scale)).toBe(1);
    expect(clampDialValue(Number.POSITIVE_INFINITY, scale)).toBe(1);
    expect(clampDialValue(4, { min: 1, max: 10, stops: [7] })).toBe(7);
  });

  test("steps linear scales with multiplier and clamping", () => {
    const scale = { min: 0, max: 100, step: 10 };
    expect(stepDialValue(50, 1, scale)).toBe(60);
    expect(stepDialValue(50, -1, scale)).toBe(40);
    expect(stepDialValue(100, 1, scale)).toBe(100);
    expect(stepDialValue(0, -1, scale)).toBe(0);
    expect(stepDialValue(50, 1, scale, 2)).toBe(70);
    expect(stepDialValue(50, -1, scale, 2)).toBe(30);
    expect(stepDialValue(50, 1, scale, 0.25)).toBe(50);
    expect(stepDialValue(50, 1, { min: 0, max: 100, step: 0 }, 0.25)).toBe(
      50.25,
    );
    expect(stepDialValue(0.3, 1, { min: 0, max: 1, step: 0.1 })).toBe(0.4);
  });

  test("treats invalid multipliers as one", () => {
    const scale = { min: 0, max: 100, step: 10 };
    expect(stepDialValue(50, 1, scale, Number.NaN)).toBe(60);
    expect(stepDialValue(50, 1, scale, 0)).toBe(60);
    expect(stepDialValue(50, 1, scale, -3)).toBe(60);
    expect(stepDialValue(50, 1, scale, Number.POSITIVE_INFINITY)).toBe(60);
  });

  test("steps through stops and clamps at the ends", () => {
    const scale = { min: 1, max: 10, stops: [1, 2, 5, 10], step: 1 };
    expect(stepDialValue(1, 1, scale)).toBe(2);
    expect(stepDialValue(2, 1, scale)).toBe(5);
    expect(stepDialValue(5, -1, scale)).toBe(2);
    expect(stepDialValue(10, 1, scale)).toBe(10);
    expect(stepDialValue(1, -1, scale)).toBe(1);
    expect(stepDialValue(2, 1, scale, 3)).toBe(10);
    expect(stepDialValue(10, -1, scale, 3)).toBe(1);
    expect(stepDialValue(1, 1, scale, 0.25)).toBe(2);
    expect(stepDialValue(1, 1, scale, 0)).toBe(2);
  });

  test("steps log scales multiplicatively and clamps to the range", () => {
    const scale = { min: 1, max: 1000, step: 1, logScale: true };
    const oneStep = stepDialValue(100, 1, scale);
    expect(oneStep).toBeCloseTo(100 * 1000 ** (1 / 999), 6);
    expect(oneStep).toBeGreaterThan(100);
    expect(stepDialValue(100, -1, scale)).toBeCloseTo(
      100 * 1000 ** (-1 / 999),
      6,
    );
    expect(stepDialValue(100, 1, scale, 0.25)).toBeCloseTo(
      100 * 1000 ** (0.25 / 999),
      6,
    );
    expect(stepDialValue(1000, 1, scale)).toBe(1000);
    expect(stepDialValue(1, -1, scale)).toBe(1);
    expect(stepDialValue(Number.NaN, 1, scale)).toBeCloseTo(
      1000 ** (1 / 999),
      6,
    );
    expect(stepDialValue(-5, 1, scale)).toBeCloseTo(1000 ** (1 / 999), 6);
    expect(
      stepDialValue(50, 1, { min: 0, max: 100, step: 10, logScale: true }),
    ).toBe(60);
  });
});

type RotaryDialPropsForTest = Parameters<typeof RotaryDial>[0];

type DialTestOverrides = Partial<
  Omit<RotaryDialPropsForTest, "value" | "onChange" | "onDetent">
> & {
  initialValue?: number;
};

function renderDial(overrides: DialTestOverrides = {}) {
  const onChange = vi.fn();
  const onDetent = vi.fn();
  const { initialValue = 50, ...rest } = overrides;
  const baseProps: RotaryDialPropsForTest = {
    id: "dial",
    label: "temperature",
    value: initialValue,
    defaultValue: 50,
    onChange,
    onDetent,
    ...rest,
  };

  function Harness() {
    const [value, setValue] = useState(initialValue);
    return createElement(RotaryDial, {
      ...baseProps,
      value,
      onChange: (next: number) => {
        onChange(next);
        setValue(next);
      },
    });
  }

  const utils = render(createElement(Harness));
  return { onChange, onDetent, ...utils };
}

describe("RotaryDial rendering and interaction", () => {
  test("exposes slider aria attributes and vertical orientation", () => {
    renderDial({ min: 0, max: 100, step: 10, initialValue: 50 });
    const slider = screen.getByRole("slider", { name: "temperature" });
    expect(slider.getAttribute("aria-label")).toBe("temperature");
    expect(slider.getAttribute("aria-valuemin")).toBe("0");
    expect(slider.getAttribute("aria-valuemax")).toBe("100");
    expect(slider.getAttribute("aria-valuenow")).toBe("50");
    expect(slider.getAttribute("aria-valuetext")).toBe("50");
    expect(slider.getAttribute("aria-orientation")).toBe("vertical");
    expect(slider.getAttribute("aria-disabled")).toBeNull();
    expect(slider.tabIndex).toBe(0);
  });

  test("uses stop bounds and custom value formatting", () => {
    renderDial({
      min: 1,
      max: 10,
      stops: [1, 2, 5, 10],
      initialValue: 5,
      unit: "%",
      formatValue: (value: number) => `${value} pct`,
    });
    const slider = screen.getByRole("slider", { name: "temperature" });
    expect(slider.getAttribute("aria-valuemin")).toBe("1");
    expect(slider.getAttribute("aria-valuemax")).toBe("10");
    expect(slider.getAttribute("aria-valuenow")).toBe("5");
    expect(slider.getAttribute("aria-valuetext")).toBe("5 pct");
  });

  test("arrows step and call onDetent in both directions", () => {
    const { onChange, onDetent } = renderDial({
      min: 0,
      max: 100,
      step: 10,
      initialValue: 50,
    });
    const slider = screen.getByRole("slider", { name: "temperature" });

    fireEvent.keyDown(slider, { key: "ArrowUp" });
    expect(onChange).toHaveBeenLastCalledWith(60);
    expect(onDetent).toHaveBeenLastCalledWith(1);

    fireEvent.keyDown(slider, { key: "ArrowRight" });
    expect(onChange).toHaveBeenLastCalledWith(70);
    expect(onDetent).toHaveBeenLastCalledWith(1);

    fireEvent.keyDown(slider, { key: "ArrowDown" });
    expect(onChange).toHaveBeenLastCalledWith(60);
    expect(onDetent).toHaveBeenLastCalledWith(-1);

    fireEvent.keyDown(slider, { key: "ArrowLeft" });
    expect(onChange).toHaveBeenLastCalledWith(50);
    expect(onDetent).toHaveBeenLastCalledWith(-1);
  });

  test("PageUp and PageDown jump several detents", () => {
    const { onChange, onDetent } = renderDial({
      min: 0,
      max: 100,
      step: 10,
      initialValue: 50,
    });
    const slider = screen.getByRole("slider", { name: "temperature" });

    fireEvent.keyDown(slider, { key: "PageUp" });
    expect(onChange).toHaveBeenLastCalledWith(80);
    expect(onDetent).toHaveBeenLastCalledWith(1);

    fireEvent.keyDown(slider, { key: "PageDown" });
    expect(onChange).toHaveBeenLastCalledWith(50);
    expect(onDetent).toHaveBeenLastCalledWith(-1);
  });

  test("PageUp on a stop list jumps three stops", () => {
    const { onChange, onDetent } = renderDial({
      min: 1,
      max: 10,
      stops: [1, 2, 5, 10],
      initialValue: 1,
    });
    const slider = screen.getByRole("slider", { name: "temperature" });
    fireEvent.keyDown(slider, { key: "PageUp" });
    expect(onChange).toHaveBeenLastCalledWith(10);
    expect(onDetent).toHaveBeenLastCalledWith(1);
  });

  test("Home and End jump to the bounds with direction detents", () => {
    const { onChange, onDetent } = renderDial({
      min: 0,
      max: 100,
      step: 10,
      initialValue: 50,
    });
    const slider = screen.getByRole("slider", { name: "temperature" });

    fireEvent.keyDown(slider, { key: "Home" });
    expect(onChange).toHaveBeenLastCalledWith(0);
    expect(onDetent).toHaveBeenLastCalledWith(-1);
    expect(slider.getAttribute("aria-valuenow")).toBe("0");

    fireEvent.keyDown(slider, { key: "End" });
    expect(onChange).toHaveBeenLastCalledWith(100);
    expect(onDetent).toHaveBeenLastCalledWith(1);
    expect(slider.getAttribute("aria-valuenow")).toBe("100");
  });

  test("Shift+arrows use the fine multiplier for non-stop scales", () => {
    const { onChange, onDetent } = renderDial({
      min: 0,
      max: 100,
      step: 0,
      initialValue: 50,
    });
    const slider = screen.getByRole("slider", { name: "temperature" });

    fireEvent.keyDown(slider, { key: "ArrowUp", shiftKey: true });
    expect(onChange).toHaveBeenLastCalledWith(50.25);
    expect(onDetent).toHaveBeenLastCalledWith(1);
    expect(slider.getAttribute("aria-valuenow")).toBe("50.25");

    fireEvent.keyDown(slider, { key: "ArrowDown", shiftKey: true });
    expect(onChange).toHaveBeenLastCalledWith(50);
    expect(onDetent).toHaveBeenLastCalledWith(-1);
  });

  test("log-scale arrow keys move multiplicatively", () => {
    const { onChange, onDetent } = renderDial({
      min: 1,
      max: 1000,
      step: 1,
      logScale: true,
      initialValue: 100,
    });
    const slider = screen.getByRole("slider", { name: "temperature" });

    fireEvent.keyDown(slider, { key: "ArrowUp" });
    expect(onChange).toHaveBeenLastCalledWith(
      expect.closeTo(100 * 1000 ** (1 / 999), 6),
    );
    expect(onDetent).toHaveBeenLastCalledWith(1);

    // Stepping back must undo the multiplicative step cleanly instead of
    // snapping the previous value onto the additive grid first.
    fireEvent.keyDown(slider, { key: "ArrowDown" });
    expect(onChange).toHaveBeenLastCalledWith(expect.closeTo(100, 6));
    expect(onDetent).toHaveBeenLastCalledWith(-1);
  });

  test("does not emit when stepping past a bound", () => {
    const { onChange, onDetent } = renderDial({
      min: 0,
      max: 100,
      step: 10,
      initialValue: 100,
    });
    const slider = screen.getByRole("slider", { name: "temperature" });
    fireEvent.keyDown(slider, { key: "ArrowUp" });
    expect(onChange).not.toHaveBeenCalled();
    expect(onDetent).not.toHaveBeenCalled();
  });

  test("double click resets to the clamped default value", () => {
    const { onChange } = renderDial({
      min: 0,
      max: 100,
      step: 10,
      initialValue: 80,
      defaultValue: 43,
    });
    const slider = screen.getByRole("slider", { name: "temperature" });
    fireEvent.doubleClick(slider);
    expect(onChange).toHaveBeenLastCalledWith(40);
    expect(slider.getAttribute("aria-valuenow")).toBe("40");
  });

  test("wheel steps up and down at the threshold", () => {
    const { onChange, onDetent } = renderDial({
      min: 0,
      max: 100,
      step: 10,
      initialValue: 50,
    });
    const slider = screen.getByRole("slider", { name: "temperature" });

    fireEvent.wheel(slider, { deltaY: -16 });
    expect(onChange).toHaveBeenLastCalledWith(60);
    expect(onDetent).toHaveBeenLastCalledWith(1);

    fireEvent.wheel(slider, { deltaY: 16 });
    expect(onChange).toHaveBeenLastCalledWith(50);
    expect(onDetent).toHaveBeenLastCalledWith(-1);
  });

  test("wheel accumulates small deltas before emitting", () => {
    const { onChange, onDetent } = renderDial({
      min: 0,
      max: 100,
      step: 10,
      initialValue: 50,
    });
    const slider = screen.getByRole("slider", { name: "temperature" });

    fireEvent.wheel(slider, { deltaY: -8 });
    expect(onChange).not.toHaveBeenCalled();
    expect(onDetent).not.toHaveBeenCalled();

    fireEvent.wheel(slider, { deltaY: -8 });
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenLastCalledWith(60);
    expect(onDetent).toHaveBeenLastCalledWith(1);
  });

  test("Shift+wheel uses the fine multiplier for non-stop scales", () => {
    const { onChange, onDetent } = renderDial({
      min: 0,
      max: 100,
      step: 0,
      initialValue: 50,
    });
    const slider = screen.getByRole("slider", { name: "temperature" });

    fireEvent.wheel(slider, { deltaY: -16, shiftKey: true });
    expect(onChange).toHaveBeenLastCalledWith(50.25);
    expect(onDetent).toHaveBeenLastCalledWith(1);
  });

  test("wheel normalizes line-mode and page-mode deltas", () => {
    const { onChange, onDetent } = renderDial({
      min: 0,
      max: 100,
      step: 10,
      initialValue: 50,
    });
    const slider = screen.getByRole("slider", { name: "temperature" });

    // DOM_DELTA_LINE: one notch is sixteen pixels, clearing the threshold.
    fireEvent.wheel(slider, { deltaY: -1, deltaMode: 1 });
    expect(onChange).toHaveBeenLastCalledWith(60);
    expect(onDetent).toHaveBeenLastCalledWith(1);

    // DOM_DELTA_PAGE: one page is 120 pixels, still a single detent.
    fireEvent.wheel(slider, { deltaY: 1, deltaMode: 2 });
    expect(onChange).toHaveBeenLastCalledWith(50);
    expect(onDetent).toHaveBeenLastCalledWith(-1);
  });

  test("wheel ignores ctrl-key pinch zoom gestures", () => {
    const { onChange, onDetent } = renderDial({
      min: 0,
      max: 100,
      step: 10,
      initialValue: 50,
    });
    const slider = screen.getByRole("slider", { name: "temperature" });

    fireEvent.wheel(slider, { deltaY: -16, ctrlKey: true });
    expect(onChange).not.toHaveBeenCalled();
    expect(onDetent).not.toHaveBeenCalled();

    // The ignored gesture must not accumulate into the next real wheel.
    fireEvent.wheel(slider, { deltaY: -100, ctrlKey: true });
    fireEvent.wheel(slider, { deltaY: -8 });
    expect(onChange).not.toHaveBeenCalled();

    fireEvent.wheel(slider, { deltaY: -8 });
    expect(onChange).toHaveBeenLastCalledWith(60);
    expect(onDetent).toHaveBeenLastCalledWith(1);
  });

  test("vertical pointer drag maps pixels to value and shift drags finely", () => {
    const { onChange, onDetent } = renderDial({
      min: 0,
      max: 100,
      step: 0,
      initialValue: 50,
    });
    const slider = screen.getByRole("slider", { name: "temperature" });

    fireEvent.pointerDown(slider, {
      pointerId: 1,
      pointerType: "mouse",
      button: 0,
      clientY: 100,
    });
    fireEvent.pointerMove(slider, { pointerId: 1, clientY: 84 });
    expect(onChange).toHaveBeenLastCalledWith(expect.closeTo(60, 6));
    expect(onDetent).toHaveBeenLastCalledWith(1);

    fireEvent.pointerUp(slider, { pointerId: 1, clientY: 84 });
    fireEvent.pointerMove(slider, { pointerId: 1, clientY: 0 });
    expect(onChange).toHaveBeenCalledTimes(1);

    fireEvent.pointerDown(slider, {
      pointerId: 2,
      pointerType: "mouse",
      button: 0,
      clientY: 100,
      shiftKey: true,
    });
    fireEvent.pointerMove(slider, {
      pointerId: 2,
      clientY: 84,
      shiftKey: true,
    });
    expect(onChange).toHaveBeenLastCalledWith(expect.closeTo(62.5, 6));
  });

  test("disabled dial reports aria-disabled, leaves tab order and ignores input", () => {
    const { onChange, onDetent } = renderDial({
      min: 0,
      max: 100,
      step: 10,
      initialValue: 50,
      disabled: true,
    });
    const slider = screen.getByRole("slider", { name: "temperature" });
    expect(slider.getAttribute("aria-disabled")).toBe("true");
    expect(slider.tabIndex).toBe(-1);

    fireEvent.keyDown(slider, { key: "ArrowUp" });
    fireEvent.keyDown(slider, { key: "End" });
    fireEvent.doubleClick(slider);
    fireEvent.wheel(slider, { deltaY: -32 });
    expect(onChange).not.toHaveBeenCalled();
    expect(onDetent).not.toHaveBeenCalled();
  });
});

function focusSomethingElse(): void {
  const other = document.createElement("button");
  document.body.appendChild(other);
  other.focus();
  other.remove();
}

function renderTray(
  activeMatId = 49,
  hotbarIds: readonly number[] = DEFAULT_HOTBAR_IDS,
) {
  const onSelectMat = vi.fn();
  const onPinHotbar = vi.fn();
  const onDetent = vi.fn();
  const utils = render(
    createElement(SpecimenTray, {
      activeMatId,
      hotbarIds,
      onSelectMat,
      onPinHotbar,
      onDetent,
    }),
  );
  return { ...utils, onSelectMat, onPinHotbar, onDetent };
}

describe("SpecimenTray", () => {
  test("renders ten family tabs with counts and the active family selected", () => {
    renderTray(49);
    const tabs = screen.getAllByRole("tab");
    expect(tabs).toHaveLength(10);
    for (const family of MATERIAL_FAMILIES) {
      const tab = tabs.find((node) => node.textContent?.includes(family.name));
      expect(tab).toBeDefined();
      expect(tab?.textContent).toContain(String(family.count));
    }
    const selected = tabs.filter(
      (tab) => tab.getAttribute("aria-selected") === "true",
    );
    expect(selected).toHaveLength(1);
    expect(selected[0].textContent).toContain("metals");
    expect(selected[0].getAttribute("data-active")).toBe("true");
  });

  test("lists the twelve metals and clicking a chip selects it with detent", () => {
    const { onSelectMat, onDetent, container } = renderTray(49);
    expect(screen.getAllByRole("option")).toHaveLength(12);
    const copper = container.querySelector<HTMLButtonElement>(
      '[role="option"][data-mat-id="49"]',
    );
    expect(copper).not.toBeNull();
    expect(copper?.getAttribute("aria-selected")).toBe("true");
    expect(copper?.getAttribute("data-active")).toBe("true");
    expect(
      copper?.querySelector('span[aria-hidden="true"]')?.getAttribute("style"),
    ).toMatch(/rgb\(195,\s*112,\s*68\)/);

    const gold = container.querySelector<HTMLButtonElement>(
      '[role="option"][data-mat-id="51"]',
    );
    expect(gold).not.toBeNull();
    expect(gold?.getAttribute("title")).toBe("#051 gold · metals");
    expect(gold?.getAttribute("aria-selected")).toBe("false");
    const goldSwatch = gold?.querySelector('span[aria-hidden="true"]');
    expect(goldSwatch).not.toBeNull();
    const swatchStyle = goldSwatch?.getAttribute("style") ?? "";
    expect(swatchStyle).toMatch(/rgb\(201,\s*162,\s*39\)/);
    expect(swatchStyle).toContain("#C9A227");
    if (gold) {
      fireEvent.click(gold);
    }
    expect(onSelectMat).toHaveBeenCalledWith(51);
    expect(onDetent).toHaveBeenLastCalledWith(1);
  });

  test("selecting a lower id reports a negative detent", () => {
    const { onSelectMat, onDetent, container } = renderTray(51);
    const copper = container.querySelector<HTMLButtonElement>(
      '[role="option"][data-mat-id="49"]',
    );
    expect(copper).not.toBeNull();
    if (copper) {
      fireEvent.click(copper);
    }
    expect(onSelectMat).toHaveBeenCalledWith(49);
    expect(onDetent).toHaveBeenLastCalledWith(-1);
  });

  test("typing a query filters to matching options", () => {
    const { container } = renderTray(49);
    const input = screen.getByRole("searchbox", { name: "search specimens" });
    fireEvent.change(input, { target: { value: "gold" } });
    expect(input).toHaveProperty("value", "gold");

    const options = screen.getAllByRole("option");
    expect(options).toHaveLength(5);
    expect(options[0].getAttribute("data-mat-id")).toBe("51");
    const gold = container.querySelector('[role="option"][data-mat-id="51"]');
    expect(gold?.getAttribute("title")).toBe("#051 gold · metals");
    expect(gold?.textContent).toContain("AU");
    expect(gold?.textContent).toContain("gold");
    expect(
      screen.getByRole("listbox", { name: "search results for gold" }),
    ).not.toBeNull();

    const tabs = screen.getAllByRole("tab");
    expect(
      tabs.some((tab) => tab.getAttribute("aria-selected") === "true"),
    ).toBe(false);
    expect(tabs.some((tab) => tab.getAttribute("data-active") === "true")).toBe(
      false,
    );
    expect(screen.getByRole("status").textContent).toBe(
      "5 matches across all families",
    );
    expect(options[0].getAttribute("data-active")).toBe("true");
    expect(options[0].id).not.toBe("");
    expect(input.getAttribute("aria-activedescendant")).toBe(options[0].id);
  });

  test("a uniquely matching query leaves a single option", () => {
    const { container } = renderTray(49);
    const input = screen.getByRole("searchbox", { name: "search specimens" });
    fireEvent.change(input, { target: { value: "#051" } });
    const options = screen.getAllByRole("option");
    expect(options).toHaveLength(1);
    expect(options[0].getAttribute("data-mat-id")).toBe("51");
    expect(options[0].getAttribute("title")).toBe("#051 gold · metals");
    expect(
      container.querySelector('[role="option"][data-mat-id="51"]'),
    ).not.toBeNull();
    expect(screen.getByRole("status").textContent).toBe(
      "1 match across all families",
    );
    expect(options[0].getAttribute("data-active")).toBe("true");
    expect(input.getAttribute("aria-activedescendant")).toBe(options[0].id);
  });

  test("shows an empty message when nothing matches", () => {
    renderTray(49);
    const input = screen.getByRole("searchbox", { name: "search specimens" });
    fireEvent.change(input, { target: { value: "zzzzzz" } });
    expect(screen.getByText('no specimens match "zzzzzz"')).not.toBeNull();
    expect(screen.queryAllByRole("option")).toHaveLength(0);
  });

  test("Escape clears a non-empty query and keeps focus", () => {
    renderTray(49);
    const input = screen.getByRole("searchbox", {
      name: "search specimens",
    }) as HTMLInputElement;
    fireEvent.change(input, { target: { value: "gold" } });
    input.focus();
    expect(document.activeElement).toBe(input);

    fireEvent.keyDown(input, { key: "Escape" });
    expect(input.value).toBe("");
    expect(document.activeElement).toBe(input);
    expect(screen.getAllByRole("option")).toHaveLength(12);
  });

  test("Escape on an empty query blurs the search input", () => {
    renderTray(49);
    const input = screen.getByRole("searchbox", {
      name: "search specimens",
    }) as HTMLInputElement;
    input.focus();
    expect(document.activeElement).toBe(input);

    fireEvent.keyDown(input, { key: "Escape" });
    expect(document.activeElement).not.toBe(input);
  });

  test("clicking a family tab switches family, clears search and emits detent", () => {
    const { onDetent } = renderTray(49);
    const input = screen.getByRole("searchbox", {
      name: "search specimens",
    }) as HTMLInputElement;
    fireEvent.change(input, { target: { value: "gold" } });
    expect(screen.getAllByRole("option")).toHaveLength(5);
    expect(
      document.querySelector('[role="option"][data-mat-id="51"]'),
    ).not.toBeNull();

    const opticsTab = screen
      .getAllByRole("tab")
      .find((tab) => tab.textContent?.includes("optics"));
    expect(opticsTab).toBeDefined();
    if (opticsTab) {
      fireEvent.click(opticsTab);
    }

    expect(input.value).toBe("");
    expect(opticsTab?.getAttribute("aria-selected")).toBe("true");
    expect(screen.getAllByRole("option")).toHaveLength(12);
    expect(
      document.querySelector('[role="option"][data-mat-id="103"]'),
    ).not.toBeNull();
    expect(onDetent).toHaveBeenLastCalledWith(1);
  });

  test('window "/" focuses the search input when not typing', () => {
    renderTray(49);
    const input = screen.getByRole("searchbox", {
      name: "search specimens",
    }) as HTMLInputElement;
    input.blur();
    expect(document.activeElement).not.toBe(input);

    fireEvent.keyDown(window, { key: "/" });
    expect(document.activeElement).toBe(input);
  });

  test("arrow keys move between family tabs and activate them", () => {
    const { onDetent, onSelectMat } = renderTray(49);
    const metals = screen
      .getAllByRole("tab")
      .find((tab) => tab.textContent?.includes("metals"));
    expect(metals).toBeDefined();
    if (metals) {
      metals.focus();
      fireEvent.keyDown(metals, { key: "ArrowRight" });
    }
    let selected = screen
      .getAllByRole("tab")
      .find((tab) => tab.getAttribute("aria-selected") === "true");
    expect(selected?.textContent).toContain("energetics");
    expect(document.activeElement).toBe(selected);
    expect(onDetent).toHaveBeenLastCalledWith(1);

    if (selected) {
      fireEvent.keyDown(selected, { key: "Home" });
    }
    selected = screen
      .getAllByRole("tab")
      .find((tab) => tab.getAttribute("aria-selected") === "true");
    expect(selected?.textContent).toContain("granular");
    expect(onDetent).toHaveBeenLastCalledWith(-1);

    if (selected) {
      fireEvent.keyDown(selected, { key: "End" });
    }
    selected = screen
      .getAllByRole("tab")
      .find((tab) => tab.getAttribute("aria-selected") === "true");
    expect(selected?.textContent).toContain("mechanisms");
    expect(onDetent).toHaveBeenLastCalledWith(1);

    if (selected) {
      fireEvent.keyDown(selected, { key: "ArrowLeft" });
    }
    selected = screen
      .getAllByRole("tab")
      .find((tab) => tab.getAttribute("aria-selected") === "true");
    expect(selected?.textContent).toContain("optics");
    expect(onSelectMat).not.toHaveBeenCalled();
  });

  test("search input arrows move option focus and Enter selects it", () => {
    const { onSelectMat } = renderTray(49);
    const input = screen.getByRole("searchbox", {
      name: "search specimens",
    }) as HTMLInputElement;
    fireEvent.change(input, { target: { value: "gold" } });
    const options = screen.getAllByRole("option");
    expect(options).toHaveLength(5);
    expect(options[0].getAttribute("data-mat-id")).toBe("51");
    expect(options[0].getAttribute("data-active")).toBe("true");
    expect(input.getAttribute("aria-activedescendant")).toBe(options[0].id);

    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(options[1].tabIndex).toBe(0);
    expect(options[1].getAttribute("data-active")).toBe("true");
    expect(options[0].getAttribute("data-active")).not.toBe("true");
    expect(input.getAttribute("aria-activedescendant")).toBe(options[1].id);

    fireEvent.keyDown(input, { key: "ArrowUp" });
    expect(options[0].getAttribute("data-active")).toBe("true");
    expect(options[1].getAttribute("data-active")).not.toBe("true");
    expect(input.getAttribute("aria-activedescendant")).toBe(options[0].id);

    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onSelectMat).toHaveBeenCalledTimes(1);
    expect(onSelectMat).toHaveBeenCalledWith(76);
  });

  test("focus previews a specimen in the footer and blur restores the active one", () => {
    const { container } = renderTray(49);
    const gold = container.querySelector<HTMLButtonElement>(
      '[role="option"][data-mat-id="51"]',
    );
    expect(gold).not.toBeNull();
    if (gold) {
      fireEvent.focus(gold);
    }
    expect(container.textContent).toContain("soft yellow noble metal");
    expect(container.textContent).toContain("melt 1337 K");
    expect(container.textContent).toContain("IOR 1.68");

    if (gold) {
      fireEvent.blur(gold);
    }
    expect(container.textContent).toContain(
      "warm red metal of high conductance",
    );
  });

  test("clear search button resets the query and returns focus", () => {
    renderTray(49);
    const input = screen.getByRole("searchbox", {
      name: "search specimens",
    }) as HTMLInputElement;
    fireEvent.change(input, { target: { value: "gold" } });
    expect(screen.getByRole("status").textContent).toBe(
      "5 matches across all families",
    );
    const clear = screen.getByRole("button", { name: "clear search" });
    fireEvent.click(clear);
    expect(input.value).toBe("");
    expect(document.activeElement).toBe(input);
    expect(screen.getAllByRole("option")).toHaveLength(12);
    expect(screen.queryByRole("status")).toBeNull();
    const selected = screen
      .getAllByRole("tab")
      .filter((tab) => tab.getAttribute("aria-selected") === "true");
    expect(selected).toHaveLength(1);
    expect(selected[0].textContent).toContain("metals");
    expect(selected[0].getAttribute("data-active")).toBe("true");
  });

  test("slash is ignored while typing in a text field", () => {
    renderTray(49);
    const input = screen.getByRole("searchbox", {
      name: "search specimens",
    }) as HTMLInputElement;
    focusSomethingElse();
    expect(document.activeElement).not.toBe(input);
    fireEvent.keyDown(input, { key: "/" });
    expect(document.activeElement).not.toBe(input);
  });

  test("hotbar labels and clicks select the slot material", () => {
    const { onSelectMat, onDetent } = renderTray(49);
    const labels = DEFAULT_HOTBAR_IDS.map(
      (id, index) => `slot ${index + 1}: ${getMaterial(id).name}`,
    );
    for (const label of labels) {
      expect(screen.getByRole("button", { name: label })).not.toBeNull();
    }

    const sand = screen.getByRole("button", { name: "slot 1: sand" });
    fireEvent.click(sand);
    expect(onSelectMat).toHaveBeenCalledWith(1);
    expect(onDetent).toHaveBeenLastCalledWith(-1);
  });

  test("Shift+click on a hotbar slot pins the active material instead of selecting", () => {
    const { onSelectMat, onPinHotbar, onDetent } = renderTray(49);
    const lava = screen.getByRole("button", { name: "slot 3: lava" });
    fireEvent.click(lava, { shiftKey: true });
    expect(onPinHotbar).toHaveBeenCalledTimes(1);
    expect(onPinHotbar).toHaveBeenCalledWith(2, 49);
    expect(onSelectMat).not.toHaveBeenCalled();
    expect(onDetent).toHaveBeenLastCalledWith(1);
  });
});

function makeReading(overrides: Partial<InspectReading> = {}): InspectReading {
  return {
    x: 12,
    y: 34,
    valid: true,
    mat: 51,
    variant: 0,
    life: 0,
    flags: 0,
    mass: 24,
    vx: 0,
    vy: 0,
    charge: 0,
    tempDk: 2950,
    enthalpy: 0,
    store: 0,
    pressure: 0,
    lightR: 0,
    lightG: 0,
    lightB: 0,
    o2: 0,
    ...overrides,
  };
}

describe("probe formatters", () => {
  test("formats temperature pairs in kelvin and celsius", () => {
    expect(formatTempPair(2950)).toBe("295.0 K / +21.9 °C");
    expect(formatTempPair(0)).toBe("0.0 K / -273.2 °C");
    expect(formatTempPair(2731.5)).toBe("273.2 K / +0.0 °C");
    expect(formatTempPair(-100)).toBe("-10.0 K / -283.2 °C");
  });

  test("formats pressure around standard atmosphere", () => {
    expect(formatPressureKpa(0)).toBe("101.3 kPa");
    expect(formatPressureKpa(500)).toBe("101.8 kPa");
    expect(formatPressureKpa(-500)).toBe("100.8 kPa");
  });

  test("formats signed voltage quanta", () => {
    expect(formatVoltage(0)).toBe("+0.00 V");
    expect(formatVoltage(127)).toBe("+12.70 V");
    expect(formatVoltage(-128)).toBe("-12.80 V");
  });

  test("scales 12-bit light channels to padded 8-bit decimals", () => {
    expect(formatLightRgb(0, 0, 0)).toBe("000,000,000");
    expect(formatLightRgb(4095, 4095, 4095)).toBe("255,255,255");
    expect(formatLightRgb(2048, 1024, 3072)).toBe("128,064,191");
  });

  test("formats and clamps mass", () => {
    expect(formatMass(24)).toBe("    24 u");
    expect(formatMass(9999999)).toBe("999999 u");
    expect(formatMass(-10)).toBe("     0 u");
    expect(formatMass(Number.NaN)).toBe("     0 u");
  });

  test("formats checksums high word first as sixteen lowercase hex digits", () => {
    expect(formatChecksumHex(0x89abcdef, 0x01234567)).toBe("0123456789abcdef");
    expect(formatChecksumHex(0, 0)).toBe("0000000000000000");
    expect(formatChecksumHex(-1, -1)).toBe("ffffffffffffffff");
  });

  test("formats byte sizes with 1024-based units and trims trailing zeros", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(1023)).toBe("1023 B");
    expect(formatBytes(1024)).toBe("1.0 kB");
    expect(formatBytes(1536)).toBe("1.5 kB");
    expect(formatBytes(1500000)).toBe("1.43 MB");
    expect(formatBytes(1048576)).toBe("1.0 MB");
    expect(formatBytes(-5)).toBe("0 B");
    expect(formatBytes(Number.NaN)).toBe("0 B");
    expect(formatBytes(Number.POSITIVE_INFINITY)).toBe("0 B");
  });

  test("decodes the sixteen-slot inspect buffer at valid grid points", () => {
    const buffer = new Int32Array([
      51, 2, 3, 4, 5, -6, -7, -8, 2950, 10, 11, -250, 4095, 2048, 0, 42,
    ]);
    const reading = decodeInspectBuffer(buffer, 12, 34);
    expect(reading).toEqual({
      x: 12,
      y: 34,
      valid: true,
      mat: 51,
      variant: 2,
      life: 3,
      flags: 4,
      mass: 5,
      vx: -6,
      vy: -7,
      charge: -8,
      tempDk: 2950,
      enthalpy: 10,
      store: 11,
      pressure: -250,
      lightR: 4095,
      lightG: 2048,
      lightB: 0,
      o2: 42,
    });
    const padded = new Int32Array(20);
    padded[0] = 13;
    padded[8] = 2950;
    const paddedReading = decodeInspectBuffer(padded, 0, 0);
    expect(paddedReading.valid).toBe(true);
    expect(paddedReading.mat).toBe(13);
    expect(paddedReading.tempDk).toBe(2950);
  });

  test("rejects short buffers and off-grid coordinates without throwing", () => {
    const full = new Int32Array(16);
    full[0] = 51;
    const invalidCases: Array<[Int32Array | null, number, number]> = [
      [full, -1, 0],
      [full, 512, 0],
      [full, 0, -1],
      [full, 0, 320],
      [full, 1.5, 2],
      [full, 2, Number.NaN],
      [new Int32Array(15), 12, 34],
      [null, 12, 34],
    ];
    for (const [buffer, x, y] of invalidCases) {
      const reading = decodeInspectBuffer(
        buffer as unknown as Int32Array,
        x,
        y,
      );
      expect(reading.valid).toBe(false);
      expect(reading.x).toBe(x);
      expect(reading.y).toBe(y);
      expect(reading.mat).toBe(0);
      expect(reading.tempDk).toBe(0);
      expect(reading.lightR).toBe(0);
    }
  });
});

describe("MicroscopeProbe", () => {
  test("renders a valid reading with specimen, family, telemetry and formatted cells", () => {
    render(
      createElement(MicroscopeProbe, {
        reading: makeReading({
          mat: 51,
          tempDk: 2950,
          pressure: 0,
          charge: 0,
          lightR: 0,
          lightG: 0,
          lightB: 0,
          mass: 24,
        }),
        fps: 60,
        tick: 1234,
        activeChunks: 12,
        activeCells: 345,
        checksumHex: "0123456789abcdef",
      }),
    );
    const probe = screen.getByRole("group", { name: "microscope probe" });
    expect(probe.getAttribute("data-valid")).toBe("true");
    const text = probe.textContent ?? "";
    expect(text).toContain("#051 AU gold");
    expect(text).toContain("metals");
    expect(text).toContain("295.0 K / +21.9 °C");
    expect(text).toContain("101.3 kPa");
    expect(text).toContain("+0.00 V");
    expect(text).toContain("000,000,000");
    expect(text).toContain("    24 u");
    expect(text).toContain(
      "ch  12 ·    345 cells ·  60 fps · tick    1234 · chk 01234567",
    );
    const specimenSwatch = probe.querySelector('span[aria-hidden="true"]');
    expect(specimenSwatch).not.toBeNull();
    expect(specimenSwatch?.getAttribute("style")).toMatch(
      /rgb\(201,\s*162,\s*39\)/,
    );
  });

  test("renders air ambient defaults when reading is null", () => {
    render(
      createElement(MicroscopeProbe, {
        reading: null,
        fps: 0,
        tick: 0,
        activeChunks: 0,
        activeCells: 0,
        checksumHex: "",
      }),
    );
    const probe = screen.getByRole("group", { name: "microscope probe" });
    expect(probe.getAttribute("data-valid")).toBe("false");
    const text = probe.textContent ?? "";
    expect(text).toContain("#000 air");
    expect(text).toContain("ambient");
    expect(text).toContain("295.0 K / +21.9 °C");
    expect(text).toContain("101.3 kPa");
    expect(text).toContain("+0.00 V");
    expect(text).toContain("000,000,000");
    expect(text).toContain("     0 u");
    expect(text).toContain(
      "ch   0 ·      0 cells ·   0 fps · tick       0 · chk 00000000",
    );
  });

  test("treats an invalid reading as air ambient defaults", () => {
    render(
      createElement(MicroscopeProbe, {
        reading: makeReading({ valid: false, mat: 51, tempDk: 5000 }),
        fps: 30,
        tick: 7,
        activeChunks: 3,
        activeCells: 12,
        checksumHex: "deadbeef",
      }),
    );
    const probe = screen.getByRole("group", { name: "microscope probe" });
    expect(probe.getAttribute("data-valid")).toBe("false");
    const text = probe.textContent ?? "";
    expect(text).toContain("#000 air");
    expect(text).toContain("ambient");
    expect(text).toContain("295.0 K / +21.9 °C");
    expect(text).toContain("101.3 kPa");
    expect(text).toContain("+0.00 V");
    expect(text).toContain("000,000,000");
    expect(text).toContain("     0 u");
    expect(text).toContain("chk deadbeef");
    expect(probe.querySelector('[title="deadbeef00000000"]')).not.toBeNull();
  });

  test("scales 12-bit light to 8-bit text and swatch style", () => {
    render(
      createElement(MicroscopeProbe, {
        reading: makeReading({
          lightR: 4095,
          lightG: 4095,
          lightB: 4095,
        }),
        fps: 60,
        tick: 1,
        activeChunks: 1,
        activeCells: 1,
        checksumHex: "0123456789abcdef",
      }),
    );
    const probe = screen.getByRole("group", { name: "microscope probe" });
    expect(probe.textContent).toContain("255,255,255");
    const lightCell = probe.querySelector('[title="255,255,255"]');
    expect(lightCell).not.toBeNull();
    const swatch = lightCell?.querySelector('span[aria-hidden="true"]');
    expect(swatch).not.toBeNull();
    const style = swatch?.getAttribute("style") ?? "";
    expect(style).toMatch(/rgb\(255,\s*255,\s*255\)/);
  });

  test("truncates long checksums to sixteen digits and clamps NaN light", () => {
    render(
      createElement(MicroscopeProbe, {
        reading: makeReading({
          mat: 13,
          lightR: Number.NaN,
          lightG: -10,
          lightB: 99999,
        }),
        fps: 30,
        tick: 42,
        activeChunks: 2,
        activeCells: 100,
        checksumHex: " 0123456789abcdefdeadbeef ",
      }),
    );
    const probe = screen.getByRole("group", { name: "microscope probe" });
    const text = probe.textContent ?? "";
    expect(text).toContain("#013 H2O water");
    expect(text).toContain("liquids");
    expect(text).toContain("000,000,255");
    expect(text).toContain(
      "ch   2 ·    100 cells ·  30 fps · tick      42 · chk 01234567",
    );
    expect(probe.querySelector('[title="0123456789abcdef"]')).not.toBeNull();
  });
});

describe("LensLegendStrip", () => {
  test("renders nothing for the natural lens", () => {
    const { container } = render(createElement(LensLegendStrip, { lens: 0 }));
    expect(container.firstChild).toBeNull();
    expect(container.textContent).toBe("");
  });

  test("renders truthful ramp legends with ticks and pips for lenses 1 through 4", () => {
    const legends: ReadonlyArray<{
      lens: 1 | 2 | 3 | 4;
      label: string;
      ticks: readonly string[];
      unit: string;
    }> = [
      {
        lens: 1,
        label: "thermal",
        ticks: ["50 K", "295 K", "1500 K", "3500 K+"],
        unit: "blackbody",
      },
      {
        lens: 2,
        label: "pressure",
        ticks: ["-kPa (teal)", "0 (slate)", "+kPa (terracotta)"],
        unit: "arrows = flow",
      },
      {
        lens: 3,
        label: "optics",
        ticks: ["R / G / B rays", "caustics"],
        unit: "darkroom optical bench",
      },
      {
        lens: 4,
        label: "electric",
        ticks: ["-V (blue)", "GND (mint conductors)", "+V (amber)"],
        unit: "cyan arcs",
      },
    ];

    for (const legend of legends) {
      const { unmount } = render(
        createElement(LensLegendStrip, { lens: legend.lens }),
      );
      const note = screen.getByRole("note", {
        name: `${legend.label} lens scale legend`,
      });
      expect(note.textContent).toContain(legend.label);
      expect(note.textContent).toContain(legend.unit);

      const ramp = note.querySelector("div");
      expect(ramp).not.toBeNull();

      const bar = ramp?.querySelector('[aria-hidden="true"]');
      expect(bar).not.toBeNull();
      expect(bar?.getAttribute("style")).toContain("linear-gradient(90deg");

      const pips = bar ? Array.from(bar.children) : [];
      expect(pips).toHaveLength(legend.ticks.length);
      for (const pip of pips) {
        expect(pip.getAttribute("style")).toMatch(/left:\s*\d+(\.\d+)?%/);
      }
      expect(pips[0]?.getAttribute("style")).toContain("left: 0%");
      expect(pips[pips.length - 1]?.getAttribute("style")).toContain(
        "left: 100%",
      );

      const ticks = ramp
        ? Array.from(ramp.children).find(
            (child) =>
              child !== bar && child.children.length === legend.ticks.length,
          )
        : undefined;
      expect(ticks).toBeDefined();
      expect(
        Array.from(ticks?.children ?? []).map((tick) => tick.textContent),
      ).toEqual([...legend.ticks]);
      expect(screen.getByText(legend.unit)).not.toBeNull();
      unmount();
    }
  });

  test("renders discrete biome swatches instead of a gradient for the ecology lens", () => {
    render(createElement(LensLegendStrip, { lens: 5 }));
    const note = screen.getByRole("note", {
      name: "ecology lens scale legend",
    });
    expect(note.innerHTML).not.toContain("linear-gradient");

    const list = screen.getByRole("list", {
      name: "ecology biome swatches",
    });
    expect(list).not.toBeNull();

    const items = screen.getAllByRole("listitem");
    expect(items).toHaveLength(6);
    expect(items.map((item) => item.textContent)).toEqual([
      "plant",
      "moss",
      "algae",
      "coral",
      "fungus",
      "fauna",
    ]);
    const swatchColors = [
      /rgb\(78,\s*155,\s*74\)/,
      /rgb\(79,\s*115,\s*82\)/,
      /rgb\(60,\s*145,\s*117\)/,
      /rgb\(200,\s*112,\s*104\)/,
      /rgb\(164,\s*122,\s*88\)/,
      /rgb\(220,\s*196,\s*92\)/,
    ];
    items.forEach((item, index) => {
      const swatch = item.querySelector('span[aria-hidden="true"]');
      expect(swatch).not.toBeNull();
      expect(swatch?.getAttribute("style")).toMatch(swatchColors[index]);
    });
    expect(note.textContent).toContain("ecology");
    expect(screen.getByText("biome")).not.toBeNull();
  });
});

describe("CommandMenu keyboard isolation", () => {
  test("blocks single-key shortcuts on /alchemy", () => {
    harness.pathname = "/alchemy";
    render(createElement(CommandMenu, null));
    for (const key of ["w", "h", "l", "e", "y"]) {
      fireEvent.keyDown(document, { key });
    }
    expect(harness.push).not.toHaveBeenCalled();
    expect(harness.track).not.toHaveBeenCalledWith(
      "cmdk_shortcut",
      expect.anything(),
    );
  });

  test("blocks single-key shortcuts on nested /alchemy paths", () => {
    harness.pathname = "/alchemy/lab";
    render(createElement(CommandMenu, null));
    for (const key of ["w", "h", "l", "e", "y"]) {
      fireEvent.keyDown(document, { key });
    }
    expect(harness.push).not.toHaveBeenCalled();
    expect(harness.track).not.toHaveBeenCalled();
  });

  test("blocks single-key shortcuts when the document element disables nav", () => {
    harness.pathname = "/";
    document.documentElement.setAttribute("data-disable-single-key-nav", "");
    render(createElement(CommandMenu, null));
    for (const key of ["w", "h", "l", "e", "y"]) {
      fireEvent.keyDown(document, { key });
    }
    expect(harness.push).not.toHaveBeenCalled();
    expect(harness.track).not.toHaveBeenCalled();
  });

  test("blocks single-key shortcuts when a descendant disables nav", () => {
    harness.pathname = "/";
    document.body.insertAdjacentHTML(
      "beforeend",
      "<div data-disable-single-key-nav></div>",
    );
    render(createElement(CommandMenu, null));
    for (const key of ["w", "h", "l", "e", "y"]) {
      fireEvent.keyDown(document, { key });
    }
    expect(harness.push).not.toHaveBeenCalled();
    expect(harness.track).not.toHaveBeenCalled();
  });

  test("Cmd+K and Ctrl+K still open the dialog on /alchemy and close on toggle or Escape", async () => {
    harness.pathname = "/alchemy";
    render(createElement(CommandMenu, null));

    fireEvent.keyDown(document, { key: "k", metaKey: true });
    const dialog = await screen.findByRole("dialog");
    expect(dialog).not.toBeNull();
    expect(screen.getByText("Find a page")).not.toBeNull();
    expect(screen.getByPlaceholderText("find a page")).not.toBeNull();

    fireEvent.keyDown(document, { key: "k", metaKey: true });
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });

    fireEvent.keyDown(document, { key: "k", ctrlKey: true });
    await screen.findByRole("dialog");
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
  });

  test("Cmd+K opens the dialog even when single-key nav is disabled", async () => {
    harness.pathname = "/";
    document.documentElement.setAttribute("data-disable-single-key-nav", "");
    render(createElement(CommandMenu, null));

    fireEvent.keyDown(document, { key: "k", metaKey: true });
    await screen.findByRole("dialog");
    expect(screen.getByPlaceholderText("find a page")).not.toBeNull();

    fireEvent.keyDown(document, { key: "k", ctrlKey: true });
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
  });

  test("single-key navigation works on / when not disabled and tracks the shortcut", () => {
    harness.pathname = "/";
    render(createElement(CommandMenu, null));

    fireEvent.keyDown(document, { key: "y" });
    expect(harness.push).toHaveBeenCalledTimes(1);
    expect(harness.push).toHaveBeenCalledWith("/alchemy");
    expect(harness.track).toHaveBeenCalledWith("cmdk_shortcut", {
      key: "Y",
      command: "alchemy",
    });
  });

  test("single-key navigation ignores events originating from a typing target", () => {
    harness.pathname = "/";
    render(createElement(CommandMenu, null));
    const input = document.createElement("input");
    document.body.appendChild(input);

    fireEvent.keyDown(input, { key: "y" });
    expect(harness.push).not.toHaveBeenCalled();
    expect(harness.track).not.toHaveBeenCalled();

    fireEvent.keyDown(document, { key: "w" });
    expect(harness.push).toHaveBeenCalledWith("/work");
    input.remove();
  });
});
