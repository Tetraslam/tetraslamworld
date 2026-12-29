"use client";

import {
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type RefObject,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  getMaterial,
  getMaterialsByFamily,
  MATERIAL_FAMILIES,
  type MaterialFamilyId,
  type MaterialSpec,
  searchMaterials,
} from "@/lib/alchemy/materials";
import styles from "../alchemy.module.css";
import { ClearIcon, SearchIcon } from "./icons";

const HOTBAR_SLOTS = [0, 1, 2, 3, 4, 5, 6, 7, 8] as const;

export interface SpecimenTrayProps {
  activeMatId: number;
  onSelectMat: (id: number) => void;
  hotbarIds: readonly number[];
  onPinHotbar: (slotIndex: number, matId: number) => void;
  searchInputRef?: RefObject<HTMLInputElement | null>;
  onDetent?: (dir: 1 | -1) => void;
}

function swatchStyle(mat: MaterialSpec): CSSProperties {
  return { background: mat.rgb, "--swatch": mat.rgb } as CSSProperties;
}

function specSummary(mat: MaterialSpec): string {
  const melt = mat.tMelt > 0 ? `${Math.round(mat.tMelt)} K` : "n/a";
  const boil = mat.tBoil > 0 ? `${Math.round(mat.tBoil)} K` : "n/a";
  const ior = (mat.ior > 0 ? mat.ior : 1).toFixed(2);
  return `melt ${melt} · boil ${boil} · IOR ${ior}`;
}

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false;
  }
  if (target.isContentEditable) {
    return true;
  }
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
}

export function SpecimenTray({
  activeMatId,
  onSelectMat,
  hotbarIds,
  onPinHotbar,
  searchInputRef,
  onDetent,
}: SpecimenTrayProps) {
  const internalRef = useRef<HTMLInputElement | null>(null);
  const inputRef = searchInputRef ?? internalRef;
  const idPrefix = useId();
  const panelId = `${idPrefix}-panel`;
  const listboxId = `${idPrefix}-listbox`;
  const tabId = (familyId: MaterialFamilyId) => `${idPrefix}-tab-${familyId}`;
  const optionId = (matId: number) => `${idPrefix}-opt-${matId}`;

  const activeId = getMaterial(activeMatId).id;

  const [query, setQuery] = useState("");
  const [family, setFamily] = useState<MaterialFamilyId>(
    () => getMaterial(activeMatId).family,
  );
  const [previewId, setPreviewId] = useState<number | null>(null);
  const [focusIndex, setFocusIndex] = useState(0);

  const tabRefs = useRef<
    Partial<Record<MaterialFamilyId, HTMLButtonElement | null>>
  >({});
  const chipRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const trimmed = query.trim();
  const isSearching = trimmed.length > 0;

  const results: readonly MaterialSpec[] = useMemo(
    () =>
      trimmed.length > 0
        ? searchMaterials(trimmed)
        : getMaterialsByFamily(family),
    [family, trimmed],
  );

  const activeSearchIndex =
    isSearching && results.length > 0
      ? Math.min(Math.max(focusIndex, 0), results.length - 1)
      : -1;
  const activeSearchMat =
    activeSearchIndex >= 0 ? (results[activeSearchIndex] ?? null) : null;

  const familyMeta = useMemo(
    () =>
      MATERIAL_FAMILIES.find((entry) => entry.id === family) ??
      MATERIAL_FAMILIES[0],
    [family],
  );

  useEffect(() => {
    setFamily(getMaterial(activeMatId).family);
  }, [activeMatId]);

  useEffect(() => {
    chipRefs.current.length = results.length;
    if (trimmed.length > 0) {
      setFocusIndex(0);
      return;
    }
    const activeIndex = results.findIndex((mat) => mat.id === activeId);
    setFocusIndex(activeIndex >= 0 ? activeIndex : 0);
  }, [activeId, results, trimmed]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "/" || event.metaKey || event.ctrlKey || event.altKey) {
        return;
      }
      if (isTypingTarget(event.target)) {
        return;
      }
      event.preventDefault();
      inputRef.current?.focus();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [inputRef]);

  const selectMaterial = useCallback(
    (mat: MaterialSpec) => {
      setPreviewId(null);
      onSelectMat(mat.id);
      onDetent?.(mat.id >= activeId ? 1 : -1);
      if (query.trim().length > 0) {
        setQuery("");
        setFamily(mat.family);
      } else if (mat.family !== family) {
        setFamily(mat.family);
      }
    },
    [activeId, family, onDetent, onSelectMat, query],
  );

  const activateFamily = useCallback(
    (nextFamily: MaterialFamilyId) => {
      if (nextFamily !== family) {
        onDetent?.(nextFamily >= family ? 1 : -1);
      }
      setFamily(nextFamily);
      setQuery("");
      setPreviewId(null);
    },
    [family, onDetent],
  );

  const handleHotbarClick = useCallback(
    (
      event: ReactMouseEvent<HTMLButtonElement>,
      slotIndex: number,
      mat: MaterialSpec,
    ) => {
      if (event.shiftKey) {
        onPinHotbar(slotIndex, activeId);
        onDetent?.(1);
        return;
      }
      selectMaterial(mat);
    },
    [activeId, onDetent, onPinHotbar, selectMaterial],
  );

  const handleSearchChange = useCallback((value: string) => {
    setQuery(value);
    setFocusIndex(0);
    setPreviewId(null);
  }, []);

  const handleSearchKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLInputElement>) => {
      if (event.key === "Escape") {
        if (query.length > 0) {
          event.preventDefault();
          event.stopPropagation();
          setQuery("");
          setFocusIndex(0);
          setPreviewId(null);
        } else {
          event.stopPropagation();
          inputRef.current?.blur();
        }
        return;
      }
      if (event.key === "ArrowDown") {
        if (results.length > 0) {
          event.preventDefault();
          event.stopPropagation();
          const nextIndex = Math.min(results.length - 1, focusIndex + 1);
          setFocusIndex(nextIndex);
          chipRefs.current[nextIndex]?.scrollIntoView?.({ block: "nearest" });
        }
        return;
      }
      if (event.key === "ArrowUp") {
        if (results.length > 0) {
          event.preventDefault();
          event.stopPropagation();
          const nextIndex = Math.max(0, focusIndex - 1);
          setFocusIndex(nextIndex);
          chipRefs.current[nextIndex]?.scrollIntoView?.({ block: "nearest" });
        }
        return;
      }
      if (event.key === "Enter") {
        event.preventDefault();
        event.stopPropagation();
        if (results.length > 0) {
          const clamped = Math.min(Math.max(focusIndex, 0), results.length - 1);
          const pick: MaterialSpec | undefined = results[clamped];
          if (pick) {
            selectMaterial(pick);
          }
        }
      }
    },
    [focusIndex, inputRef, query.length, results, selectMaterial],
  );

  const handleTabKey = useCallback(
    (event: ReactKeyboardEvent<HTMLButtonElement>, index: number) => {
      const count = MATERIAL_FAMILIES.length;
      let nextIndex = index;
      if (event.key === "ArrowRight") {
        nextIndex = (index + 1) % count;
      } else if (event.key === "ArrowLeft") {
        nextIndex = (index - 1 + count) % count;
      } else if (event.key === "Home") {
        nextIndex = 0;
      } else if (event.key === "End") {
        nextIndex = count - 1;
      } else {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      const nextFamily = MATERIAL_FAMILIES[nextIndex];
      if (!nextFamily) {
        return;
      }
      activateFamily(nextFamily.id);
      tabRefs.current[nextFamily.id]?.focus();
    },
    [activateFamily],
  );

  const handleChipKey = useCallback(
    (event: ReactKeyboardEvent<HTMLButtonElement>, index: number) => {
      const last = results.length - 1;
      if (last < 0) {
        return;
      }
      let next = index;
      if (event.key === "ArrowRight" || event.key === "ArrowDown") {
        next = Math.min(last, index + 1);
      } else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
        next = Math.max(0, index - 1);
      } else if (event.key === "Home") {
        next = 0;
      } else if (event.key === "End") {
        next = last;
      } else {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      setFocusIndex(next);
      chipRefs.current[next]?.focus();
    },
    [results.length],
  );

  const shownMat = getMaterial(
    previewId ?? (activeSearchMat ? activeSearchMat.id : activeId),
  );

  return (
    <div className={styles.tray}>
      <div className={styles.trayTop}>
        {/* biome-ignore lint/a11y/useSemanticElements: hotbar is a button strip; fieldset chrome would fight the tray layout */}
        <div
          className={styles.hotbar}
          role="group"
          aria-label="quick specimens"
        >
          {HOTBAR_SLOTS.map((slotIndex) => {
            const rawId = hotbarIds[slotIndex];
            if (typeof rawId !== "number" || !Number.isFinite(rawId)) {
              return null;
            }
            const mat = getMaterial(rawId);
            const isActive = mat.id === activeId;
            return (
              <button
                type="button"
                key={slotIndex}
                className={styles.hotbarChip}
                data-active={isActive ? "true" : undefined}
                onClick={(event) => handleHotbarClick(event, slotIndex, mat)}
                aria-label={`slot ${slotIndex + 1}: ${mat.name}`}
                title={`${slotIndex + 1} · ${mat.name} (shift+click pins active specimen)`}
              >
                <span className={styles.hotbarNum}>{slotIndex + 1}</span>
                <span
                  className={styles.specimenSwatch}
                  style={swatchStyle(mat)}
                  aria-hidden="true"
                />
                <span className={styles.specimenName}>{mat.short}</span>
              </button>
            );
          })}
        </div>
        <div className={styles.traySearchWrap}>
          <span className={styles.traySearchIcon} aria-hidden="true">
            <SearchIcon />
          </span>
          <input
            ref={inputRef}
            className={styles.traySearch}
            type="search"
            value={query}
            placeholder="/ search 120 specimens"
            aria-label="search specimens"
            aria-controls={results.length > 0 ? listboxId : undefined}
            aria-activedescendant={
              activeSearchMat ? optionId(activeSearchMat.id) : undefined
            }
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => handleSearchChange(event.target.value)}
            onKeyDown={handleSearchKeyDown}
          />
          {query.length > 0 ? (
            <button
              type="button"
              className={styles.traySearchClear}
              aria-label="clear search"
              onClick={() => {
                handleSearchChange("");
                inputRef.current?.focus();
              }}
            >
              <ClearIcon />
            </button>
          ) : null}
        </div>
      </div>

      <div
        className={styles.familyTabs}
        role="tablist"
        aria-label="specimen families"
      >
        {MATERIAL_FAMILIES.map((fam, index) => {
          const selected = !isSearching && family === fam.id;
          return (
            <button
              type="button"
              role="tab"
              key={fam.id}
              id={tabId(fam.id)}
              aria-selected={selected}
              aria-controls={panelId}
              tabIndex={family === fam.id ? 0 : -1}
              className={styles.familyTab}
              data-active={selected ? "true" : undefined}
              ref={(element) => {
                tabRefs.current[fam.id] = element;
              }}
              onClick={() => activateFamily(fam.id)}
              onKeyDown={(event) => handleTabKey(event, index)}
            >
              <span>{fam.name}</span>
              <span className={styles.familyCount}>{fam.count}</span>
            </button>
          );
        })}
      </div>

      <div
        id={panelId}
        role="tabpanel"
        aria-label={isSearching ? "search results" : undefined}
        aria-labelledby={isSearching ? undefined : tabId(family)}
      >
        {isSearching ? (
          // biome-ignore lint/a11y/useSemanticElements: search status banner is a block-level counter, not a form output
          <div
            className={styles.searchMatchBanner}
            role="status"
            aria-live="polite"
          >
            {results.length === 1
              ? "1 match across all families"
              : `${results.length} matches across all families`}
          </div>
        ) : null}
        {results.length === 0 ? (
          <p className={styles.specimenDesc}>
            {`no specimens match "${trimmed}"`}
          </p>
        ) : (
          <div
            className={styles.specimenGrid}
            role="listbox"
            id={listboxId}
            aria-label={
              isSearching
                ? `search results for ${trimmed}`
                : `${familyMeta.name} specimens`
            }
          >
            {results.map((mat, index) => {
              const isSelected = mat.id === activeId;
              const isSearchActive = isSearching && index === activeSearchIndex;
              const isHighlighted = isSearching ? isSearchActive : isSelected;
              return (
                <button
                  type="button"
                  role="option"
                  key={mat.id}
                  id={optionId(mat.id)}
                  className={styles.specimenChip}
                  aria-selected={isHighlighted}
                  data-active={isHighlighted ? "true" : undefined}
                  data-mat-id={mat.id}
                  tabIndex={index === focusIndex ? 0 : -1}
                  ref={(element) => {
                    chipRefs.current[index] = element;
                  }}
                  onClick={() => selectMaterial(mat)}
                  onKeyDown={(event) => handleChipKey(event, index)}
                  onFocus={() => {
                    setFocusIndex(index);
                    setPreviewId(mat.id);
                  }}
                  onBlur={() => {
                    setPreviewId((current) =>
                      current === mat.id ? null : current,
                    );
                  }}
                  onPointerEnter={() => setPreviewId(mat.id)}
                  onPointerLeave={() => {
                    setPreviewId((current) =>
                      current === mat.id ? null : current,
                    );
                  }}
                  title={`#${String(mat.id).padStart(3, "0")} ${mat.name} · ${mat.familyName}`}
                >
                  <span
                    className={styles.specimenSwatch}
                    style={swatchStyle(mat)}
                    aria-hidden="true"
                  />
                  <span className={styles.specimenSym}>{mat.symbol}</span>
                  <span className={styles.specimenName}>{mat.name}</span>
                </button>
              );
            })}
          </div>
        )}
      </div>

      <div className={styles.specimenFooter}>
        <span className={styles.specimenDesc}>{shownMat.description}</span>
        <span className={styles.specimenSpecs}>{specSummary(shownMat)}</span>
      </div>
    </div>
  );
}

export default SpecimenTray;
