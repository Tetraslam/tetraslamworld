import { NextResponse } from "next/server";

const SITE_URL = "https://tetraslam.world";

const content = `# tetraslam.world

> Personal site of Shresht Bhowmick (tetraslam) — member of technical staff @ Aire (aire.ai), prev Natural, Mosaic, MIT Media Lab.

## Accessing content

Every page on this site has a machine-readable markdown version. Append \`.md\` to any page URL:

- ${SITE_URL}/taste.md — Taste, from tetrastack (github.com/Tetraslam/tetrastack): constants, design directions, the bar, references, the stack, and rejections
- ${SITE_URL}/taste/directions/{direction}.md — One design direction: primary sources, lessons learned, sites on the web, what to avoid, and images of the sources
- ${SITE_URL}/taste/{entry}.md — An individual collected entry with media URLs, captions, notes, and credits
- ${SITE_URL}/home.md — Current homepage introduction and bio
- ${SITE_URL}/work.md — Projects, papers, talks, and experience
- ${SITE_URL}/media.md — Anime, manga, books, games, music, movies, shows
- ${SITE_URL}/links.md — Curated bookmarks and resources
- ${SITE_URL}/friends.md — People i think are cool
- ${SITE_URL}/gallery.md — Photos and visual ephemera
- ${SITE_URL}/travel.md — Travel log with locations and notes
- ${SITE_URL}/blog.md — Blog posts index (thoughts, notes, ramblings)
- ${SITE_URL}/blog/{slug}.md — Individual blog post content
- ${SITE_URL}/alchemy.md - interactive blood-compiled webassembly multi-physics laboratory (120 materials, 6 lenses, 12 scenes)

## About this site

Built with Next.js, Convex (real-time database), and Clerk (auth). Serif typography, an illustrated terrace, and light/dark appearances. Public text is available independently of the illustration and theme.

## Contact

- Site: ${SITE_URL}
- Twitter/X: @tetraslam
`;

export function GET() {
  return new NextResponse(content, {
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "public, s-maxage=3600, stale-while-revalidate=86400",
    },
  });
}
