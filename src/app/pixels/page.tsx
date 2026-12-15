"use client";

import { useUser } from "@clerk/nextjs";
import { useMutation, useQuery } from "convex/react";
import { useRef, useState } from "react";
import { PageHeader } from "@/components/page-header";
import {
  type Cell,
  createPlacementGate,
  MOSAIC_SIZE,
  moveCell,
} from "@/lib/mosaic-editor";
import { api } from "../../../convex/_generated/api";

const pigments = [
  ["ink", "#363C35"],
  ["stone", "#A5A393"],
  ["paper", "#F4F1E8"],
  ["terracotta", "#B96F53"],
  ["rose", "#D9A498"],
  ["ochre", "#CEAA61"],
  ["leaf", "#64795B"],
  ["sage", "#A8B799"],
  ["water", "#699BA6"],
  ["sky", "#B9D0DC"],
];
const coordinates = Array.from(
  { length: MOSAIC_SIZE },
  (_, coordinate) => coordinate,
);
export default function PixelsPage() {
  const { user } = useUser();
  const pixels = useQuery(api.pixelBoard.getAll, {});
  const place = useMutation(api.pixelBoard.place);
  const [color, setColor] = useState(pigments[3][1]);
  const [last, setLast] = useState<Cell | null>(null);
  const [focus, setFocus] = useState<Cell>({ x: 0, y: 0 });
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  const gate = useRef(createPlacementGate());
  const cells = useRef(new Map<string, HTMLButtonElement>());
  const map = new Map(
    pixels?.map((pixel) => [
      `${pixel.x},${pixel.y}`,
      { ...pixel, username: "username" in pixel ? pixel.username : undefined },
    ]),
  );
  // Clicking (or Enter/Space on a focused square) places the current colour
  // straight away: no separate confirm step.
  async function placeAt(cell: Cell) {
    if (gate.current.pending || !pixels) return;
    setFocus(cell);
    setPending(true);
    setMessage("");
    try {
      const written = await gate.current.place({ ...cell, color }, (draft) =>
        place({
          ...draft,
          clerkId: user?.id,
          username: user?.username || user?.firstName || undefined,
        }),
      );
      if (written) {
        setLast(cell);
        setMessage(`placed at row ${cell.y + 1}, column ${cell.x + 1}.`);
      }
    } catch {
      setMessage("couldn’t place this colour. try again.");
    } finally {
      setPending(false);
    }
  }
  return (
    <div className="max-w-4xl mx-auto px-4 py-12">
      <PageHeader title="pixels" />
      <div className="mosaic-editor">
        <p id="mosaic-help" className="mosaic-help">
          choose a colour, then click a square to paint it. arrow keys move
          between squares; enter paints the focused one.
        </p>
        <fieldset className="pigments" aria-label="Paint colours">
          {pigments.map(([name, value]) => (
            <button
              key={value}
              type="button"
              aria-label={name}
              title={name}
              aria-pressed={color === value}
              disabled={pending}
              onClick={() => {
                setColor(value);
                setMessage("");
              }}
            >
              <span style={{ backgroundColor: value }} />
            </button>
          ))}
        </fieldset>
        {!pixels ? (
          <output>loading the mosaic…</output>
        ) : (
          <table
            className="mosaic-grid"
            aria-label="Shared mosaic"
            aria-describedby="mosaic-help"
            aria-rowcount={MOSAIC_SIZE}
            aria-colcount={MOSAIC_SIZE}
          >
            <tbody>
              {coordinates.map((y) => (
                <tr key={`row-${y}`} className="mosaic-row">
                  {Array.from({ length: MOSAIC_SIZE }, (_, x) => {
                    const key = `${x},${y}`,
                      pixel = map.get(key),
                      active = last?.x === x && last.y === y;
                    return (
                      <td key={key}>
                        <button
                          type="button"
                          ref={(element) => {
                            if (element) cells.current.set(key, element);
                            else cells.current.delete(key);
                          }}
                          tabIndex={focus.x === x && focus.y === y ? 0 : -1}
                          disabled={pending}
                          aria-label={`row ${y + 1}, column ${x + 1}${pixel ? `, ${pixel.color}, by ${pixel.username || "anonymous"}` : ", empty"}`}
                          onFocus={() => setFocus({ x, y })}
                          onClick={() => placeAt({ x, y })}
                          onKeyDown={(event) => {
                            if (gate.current.pending) return;
                            if (
                              [
                                "ArrowLeft",
                                "ArrowRight",
                                "ArrowUp",
                                "ArrowDown",
                                "Home",
                                "End",
                              ].includes(event.key)
                            ) {
                              event.preventDefault();
                              const next = moveCell({ x, y }, event.key);
                              setFocus(next);
                              cells.current.get(`${next.x},${next.y}`)?.focus();
                            }
                          }}
                          style={{
                            backgroundColor:
                              pixel?.color || "var(--pixel-empty)",
                          }}
                          className={
                            active ? "mosaic-cell selected" : "mosaic-cell"
                          }
                        />
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <div className="mosaic-actions">
          <span>
            {pending
              ? "placing…"
              : "click any square to paint it with the selected colour."}
          </span>
        </div>
        <output className="mosaic-message">{message}</output>
      </div>
    </div>
  );
}
