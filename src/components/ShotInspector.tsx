import { useEffect, useMemo, useState } from "react";
import type { LucideIcon } from "lucide-react";
import {
  Braces,
  CheckCircle2,
  ChevronDown,
  ClipboardCheck,
  Crop,
  Focus,
  Image,
  MousePointerClick,
  Save,
  Settings2
} from "lucide-react";
import type {
  LoadedProject,
  NormalizedRect,
  SceneManifest,
  ShotManifest,
  ShotStep
} from "../shared/types";

type InspectorTab = "camera" | "scene" | "checks";

function lines(value?: string[]): string {
  return (value ?? []).join("\n");
}

function parseLines(value: string): string[] {
  return value.split(/\r?\n/).map((item) => item.trim()).filter(Boolean);
}

function numberValue(value: string, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

export function ShotInspector({
  project,
  shot,
  frameRect,
  dirtyFrame,
  onSave,
  saving
}: {
  project: LoadedProject;
  shot: ShotManifest;
  frameRect?: NormalizedRect;
  dirtyFrame?: boolean;
  onSave: (shot: ShotManifest, scene: SceneManifest) => Promise<void>;
  saving?: boolean;
}) {
  const [tab, setTab] = useState<InspectorTab>("camera");
  const [draft, setDraft] = useState<ShotManifest>(shot);
  const scene = useMemo(
    () => project.scenes.find((item) => item.id === draft.sceneId) ?? project.scenes[0]!,
    [draft.sceneId, project.scenes]
  );
  const [sceneDraft, setSceneDraft] = useState<SceneManifest>(scene);
  const [stepsText, setStepsText] = useState(() => JSON.stringify(scene.steps, null, 2));
  const [localError, setLocalError] = useState<string>();

  useEffect(() => {
    setDraft(shot);
    const nextScene = project.scenes.find((item) => item.id === shot.sceneId) ?? project.scenes[0]!;
    setSceneDraft(nextScene);
    setStepsText(JSON.stringify(nextScene.steps, null, 2));
    setLocalError(undefined);
  }, [project, shot]);

  useEffect(() => {
    if (!frameRect || !dirtyFrame) return;
    setDraft((current) => ({
      ...current,
      frame: {
        kind: "normalized",
        rect: frameRect,
        aspectRatio: current.frame.kind === "viewport" ? undefined : current.frame.aspectRatio
      }
    }));
  }, [dirtyFrame, frameRect]);

  const update = <K extends keyof ShotManifest>(key: K, value: ShotManifest[K]): void => {
    setDraft((current) => ({ ...current, [key]: value }));
  };

  const updateRect = (key: keyof NormalizedRect, value: number): void => {
    const rect = draft.frame.kind === "normalized"
      ? draft.frame.rect
      : draft.frame.kind === "anchor" && draft.frame.fallback
        ? draft.frame.fallback
        : { x: 0, y: 0, width: 1, height: 1 };
    update("frame", {
      kind: "normalized",
      rect: { ...rect, [key]: value },
      aspectRatio: draft.frame.kind === "viewport" ? undefined : draft.frame.aspectRatio
    });
  };

  const save = async (): Promise<void> => {
    try {
      setLocalError(undefined);
      const parsed = JSON.parse(stepsText) as ShotStep[];
      if (!Array.isArray(parsed)) throw new Error("Scene steps must be a JSON array.");
      await onSave(draft, { ...sceneDraft, steps: parsed });
    } catch (error) {
      setLocalError(error instanceof Error ? error.message : String(error));
    }
  };

  const currentRect = draft.frame.kind === "normalized"
    ? draft.frame.rect
    : draft.frame.kind === "anchor" && draft.frame.fallback
      ? draft.frame.fallback
      : { x: 0, y: 0, width: 1, height: 1 };

  return (
    <aside className="inspector">
      <div className="inspector-tabs">
        <button type="button" className={tab === "camera" ? "is-active" : ""} onClick={() => setTab("camera")}>
          <Crop size={14} /> Camera
        </button>
        <button type="button" className={tab === "scene" ? "is-active" : ""} onClick={() => setTab("scene")}>
          <MousePointerClick size={14} /> Scene
        </button>
        <button type="button" className={tab === "checks" ? "is-active" : ""} onClick={() => setTab("checks")}>
          <ClipboardCheck size={14} /> Checks
        </button>
      </div>

      <div className="inspector-scroll">
        <section className="inspector-identity">
          <label>
            Shot name
            <input value={draft.name} onChange={(event) => update("name", event.target.value)} />
          </label>
          <p>{draft.description || "No description"}</p>
        </section>

        {tab === "camera" ? (
          <>
            <InspectorGroup icon={Focus} title="Viewport">
              <div className="field-grid field-grid--3">
                <NumberField label="Width" value={draft.viewport.width} onChange={(value) => update("viewport", { ...draft.viewport, width: value })} />
                <NumberField label="Height" value={draft.viewport.height} onChange={(value) => update("viewport", { ...draft.viewport, height: value })} />
                <NumberField label="DPR" value={draft.viewport.deviceScaleFactor ?? 1} step={0.25} onChange={(value) => update("viewport", { ...draft.viewport, deviceScaleFactor: value })} />
              </div>
            </InspectorGroup>

            <InspectorGroup icon={Crop} title="Framing">
              <label className="field">
                Strategy
                <span className="select-field">
                  <select
                    value={draft.frame.kind}
                    onChange={(event) => {
                      const kind = event.target.value;
                      if (kind === "viewport") update("frame", { kind: "viewport" });
                      else if (kind === "anchor") {
                        update("frame", {
                          kind: "anchor",
                          selector: "[data-photoshoot-anchor]",
                          padding: { top: 24, right: 24, bottom: 24, left: 24 },
                          fallback: currentRect,
                          aspectRatio: "16:9"
                        });
                      } else {
                        update("frame", { kind: "normalized", rect: currentRect, aspectRatio: "16:9" });
                      }
                    }}
                  >
                    <option value="normalized">Normalized rectangle</option>
                    <option value="anchor">Semantic anchor</option>
                    <option value="viewport">Full viewport</option>
                  </select>
                  <ChevronDown size={13} />
                </span>
              </label>

              {draft.frame.kind === "anchor" ? (
                <>
                  <label className="field">
                    Selector
                    <input
                      value={draft.frame.selector}
                      onChange={(event) => {
                        if (draft.frame.kind === "anchor") {
                          update("frame", { ...draft.frame, selector: event.target.value });
                        }
                      }}
                    />
                  </label>
                  <div className="field-grid field-grid--4">
                    {(["top", "right", "bottom", "left"] as const).map((key) => (
                      <NumberField
                        key={key}
                        label={key[0].toUpperCase()}
                        value={draft.frame.kind === "anchor" ? draft.frame.padding[key] : 0}
                        onChange={(value) => {
                          if (draft.frame.kind === "anchor") {
                            update("frame", {
                              ...draft.frame,
                              padding: { ...draft.frame.padding, [key]: value }
                            });
                          }
                        }}
                      />
                    ))}
                  </div>
                </>
              ) : null}

              {draft.frame.kind !== "viewport" ? (
                <>
                  <div className="field-grid field-grid--4">
                    <NumberField label="X" value={currentRect.x} step={0.01} onChange={(value) => updateRect("x", value)} />
                    <NumberField label="Y" value={currentRect.y} step={0.01} onChange={(value) => updateRect("y", value)} />
                    <NumberField label="W" value={currentRect.width} step={0.01} onChange={(value) => updateRect("width", value)} />
                    <NumberField label="H" value={currentRect.height} step={0.01} onChange={(value) => updateRect("height", value)} />
                  </div>
                  <label className="field">
                    Aspect ratio
                    <input
                      value={draft.frame.aspectRatio ?? ""}
                      placeholder="16:9"
                      onChange={(event) => {
                        if (draft.frame.kind !== "viewport") update("frame", { ...draft.frame, aspectRatio: event.target.value || undefined });
                      }}
                    />
                  </label>
                </>
              ) : null}
            </InspectorGroup>

            <InspectorGroup icon={Image} title="Composition">
              <div className="field-grid field-grid--2">
                <NumberField label="Output W" value={draft.composition.width} onChange={(value) => update("composition", { ...draft.composition, width: value })} />
                <NumberField label="Output H" value={draft.composition.height} onChange={(value) => update("composition", { ...draft.composition, height: value })} />
              </div>
              <div className="field-grid field-grid--3">
                <NumberField label="Padding" value={draft.composition.padding} onChange={(value) => update("composition", { ...draft.composition, padding: value })} />
                <NumberField label="Radius" value={draft.composition.radius} onChange={(value) => update("composition", { ...draft.composition, radius: value })} />
                <label className="field">
                  Background
                  <input type="color" value={draft.composition.background} onChange={(event) => update("composition", { ...draft.composition, background: event.target.value })} />
                </label>
              </div>
              <Toggle label="Browser frame" checked={Boolean(draft.composition.browserFrame)} onChange={(value) => update("composition", { ...draft.composition, browserFrame: value })} />
              <Toggle label="Drop shadow" checked={draft.composition.shadow} onChange={(value) => update("composition", { ...draft.composition, shadow: value })} />
              <label className="field">
                Caption title
                <input value={draft.composition.title ?? ""} onChange={(event) => update("composition", { ...draft.composition, title: event.target.value || undefined })} />
              </label>
              <label className="field">
                Caption subtitle
                <input value={draft.composition.subtitle ?? ""} onChange={(event) => update("composition", { ...draft.composition, subtitle: event.target.value || undefined })} />
              </label>
            </InspectorGroup>
          </>
        ) : null}

        {tab === "scene" ? (
          <>
            <InspectorGroup icon={Settings2} title="Scene setup">
              <label className="field">
                Scene
                <span className="select-field">
                  <select
                    value={draft.sceneId}
                    onChange={(event) => {
                      const id = event.target.value;
                      const next = project.scenes.find((item) => item.id === id);
                      update("sceneId", id);
                      if (next) {
                        setSceneDraft(next);
                        setStepsText(JSON.stringify(next.steps, null, 2));
                      }
                    }}
                  >
                    {project.scenes.map((item) => <option value={item.id} key={item.id}>{item.name}</option>)}
                  </select>
                  <ChevronDown size={13} />
                </span>
              </label>
              <label className="field">
                Route
                <input value={sceneDraft.path} onChange={(event) => setSceneDraft((current) => ({ ...current, path: event.target.value }))} />
              </label>
              <label className="field">
                Color scheme
                <span className="select-field">
                  <select
                    value={sceneDraft.colorScheme ?? "dark"}
                    onChange={(event) => setSceneDraft((current) => ({ ...current, colorScheme: event.target.value as "light" | "dark" }))}
                  >
                    <option value="dark">Dark</option>
                    <option value="light">Light</option>
                  </select>
                  <ChevronDown size={13} />
                </span>
              </label>
              <Toggle
                label="Reduce motion"
                checked={sceneDraft.reducedMotion !== false}
                onChange={(value) => setSceneDraft((current) => ({ ...current, reducedMotion: value }))}
              />
              <label className="field">
                Adapter scene (optional)
                <input
                  value={sceneDraft.adapter?.scene ?? ""}
                  placeholder="dashboard-hero"
                  onChange={(event) => setSceneDraft((current) => ({
                    ...current,
                    adapter: event.target.value
                      ? { scene: event.target.value, readyTimeoutMs: current.adapter?.readyTimeoutMs ?? 30000 }
                      : undefined
                  }))}
                />
              </label>
            </InspectorGroup>

            <InspectorGroup icon={Braces} title="Action recipe" count={sceneDraft.steps.length}>
              <p className="group-help">Actions run after the initial route opens. Selectors are preferred over screen coordinates.</p>
              <textarea
                className="code-editor"
                value={stepsText}
                spellCheck={false}
                onChange={(event) => setStepsText(event.target.value)}
                aria-label="Scene actions JSON"
              />
            </InspectorGroup>

            <InspectorGroup icon={Focus} title="Hidden during capture">
              <textarea
                value={lines(sceneDraft.hideSelectors)}
                placeholder=".dev-toolbar&#10;[data-live-clock]"
                onChange={(event) => setSceneDraft((current) => ({ ...current, hideSelectors: parseLines(event.target.value) }))}
              />
            </InspectorGroup>
          </>
        ) : null}

        {tab === "checks" ? (
          <>
            <InspectorGroup icon={CheckCircle2} title="Content checks">
              <label className="field">
                Required text
                <textarea
                  value={lines(draft.validation.requiredText)}
                  placeholder="Revenue&#10;Expenses"
                  onChange={(event) => update("validation", { ...draft.validation, requiredText: parseLines(event.target.value) })}
                />
              </label>
              <label className="field">
                Forbidden text
                <textarea
                  value={lines(draft.validation.forbiddenText)}
                  placeholder="Loading…&#10;Error"
                  onChange={(event) => update("validation", { ...draft.validation, forbiddenText: parseLines(event.target.value) })}
                />
              </label>
              <label className="field">
                Required selectors
                <textarea
                  value={lines(draft.validation.requiredSelectors)}
                  placeholder="[data-ready]"
                  onChange={(event) => update("validation", { ...draft.validation, requiredSelectors: parseLines(event.target.value) })}
                />
              </label>
              <label className="field">
                Forbidden selectors
                <textarea
                  value={lines(draft.validation.forbiddenSelectors)}
                  placeholder=".error-banner"
                  onChange={(event) => update("validation", { ...draft.validation, forbiddenSelectors: parseLines(event.target.value) })}
                />
              </label>
            </InspectorGroup>

            <InspectorGroup icon={ClipboardCheck} title="Stability">
              <NumberField
                label="Stable for (ms)"
                value={draft.validation.stableForMs ?? 500}
                onChange={(value) => update("validation", { ...draft.validation, stableForMs: value })}
              />
              <Toggle
                label="Fail on console errors"
                checked={Boolean(draft.validation.failOnConsoleError)}
                onChange={(value) => update("validation", { ...draft.validation, failOnConsoleError: value })}
              />
              <Toggle
                label="Reject horizontal overflow"
                checked={Boolean(draft.validation.noHorizontalOverflow)}
                onChange={(value) => update("validation", { ...draft.validation, noHorizontalOverflow: value })}
              />
            </InspectorGroup>

            <InspectorGroup icon={Image} title="Approved asset">
              <label className="field">
                Directory
                <input
                  value={draft.output.approvedDirectory}
                  onChange={(event) => update("output", { ...draft.output, approvedDirectory: event.target.value })}
                />
              </label>
              <label className="field">
                Filename
                <input
                  value={draft.output.filename}
                  onChange={(event) => update("output", { ...draft.output, filename: event.target.value })}
                />
              </label>
            </InspectorGroup>
          </>
        ) : null}
      </div>

      <footer className="inspector-footer">
        {localError ? <p className="inspector-error">{localError}</p> : null}
        <button type="button" className="primary-button primary-button--full" onClick={save} disabled={saving}>
          <Save size={15} />
          {saving ? "Saving recipe…" : "Save recipe"}
        </button>
      </footer>
    </aside>
  );
}

function InspectorGroup({
  icon: Icon,
  title,
  count,
  children
}: {
  icon: LucideIcon;
  title: string;
  count?: number;
  children: React.ReactNode;
}) {
  return (
    <section className="inspector-group">
      <header>
        <span><Icon size={14} /> {title}</span>
        {count !== undefined ? <em>{count}</em> : null}
      </header>
      <div>{children}</div>
    </section>
  );
}

function NumberField({
  label,
  value,
  onChange,
  step = 1
}: {
  label: string;
  value: number;
  onChange: (value: number) => void;
  step?: number;
}) {
  return (
    <label className="field field--number">
      {label}
      <input
        type="number"
        value={Number.isFinite(value) ? value : 0}
        step={step}
        onChange={(event) => onChange(numberValue(event.target.value, value))}
      />
    </label>
  );
}

function Toggle({
  label,
  checked,
  onChange
}: {
  label: string;
  checked: boolean;
  onChange: (value: boolean) => void;
}) {
  return (
    <label className="toggle-row">
      <span>{label}</span>
      <input type="checkbox" checked={checked} onChange={(event) => onChange(event.target.checked)} />
      <i aria-hidden="true" />
    </label>
  );
}
