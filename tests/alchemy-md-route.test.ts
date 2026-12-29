import { expect, test, vi } from "vitest";
import { GET } from "@/app/api/md/[...path]/route";
import { MATERIAL_FAMILIES } from "@/lib/alchemy/materials";
import { LENSES, SCENES, TOOLS } from "@/lib/alchemy/scenes";

vi.mock("convex/nextjs", () => ({
  fetchQuery: vi.fn(),
  fetchMutation: vi.fn(),
}));
vi.mock("@/lib/home-content", () => ({
  getHomeContent: vi.fn(),
}));
vi.mock("@/lib/tetrastack/book", () => ({
  getDirectionPage: vi.fn(),
  getTasteEntries: vi.fn(),
}));
vi.mock("@/lib/tetrastack/load", () => ({
  getTetrastackFiles: vi.fn(),
}));

test("alchemy markdown mirrors the scene, lens, and material catalogs", async () => {
  expect(SCENES).toHaveLength(12);
  expect(LENSES).toHaveLength(6);
  expect(TOOLS).toHaveLength(9);
  expect(MATERIAL_FAMILIES).toHaveLength(10);

  const response = await GET(
    new Request("https://tetraslam.world/alchemy.md"),
    {
      params: Promise.resolve({ path: ["alchemy"] }),
    },
  );

  expect(response.status).toBe(200);
  expect(response.headers.get("Content-Type")).toContain("text/markdown");

  const markdown = await response.text();
  expect(markdown).toContain(
    "# alchemy — interactive multi-physics laboratory",
  );
  expect(markdown).toContain("https://tetraslam.world/alchemy");

  for (const scene of SCENES) {
    expect(markdown).toContain(scene.title);
  }
  for (const lens of LENSES) {
    expect(markdown).toContain(lens.name);
  }
  for (const tool of TOOLS) {
    expect(markdown).toContain(tool.label);
  }
  for (const family of MATERIAL_FAMILIES) {
    expect(markdown).toContain(family.name);
  }
});
