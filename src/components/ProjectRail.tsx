import { useMemo, useState } from "react";
import { Box, Camera, ChevronDown, Layers3, PackageOpen, Plus, Search } from "lucide-react";
import type { LoadedProject, ProjectSummary, ShotStatus } from "../shared/types";
import { StatusPill } from "./Status";

export function ProjectRail({
  projects,
  project,
  selectedShotId,
  onProjectChange,
  onShotChange,
  onRunPack,
  onCreateProject,
  shotStatuses
}: {
  projects: ProjectSummary[];
  project?: LoadedProject;
  selectedShotId?: string;
  onProjectChange: (id: string) => void;
  onShotChange: (id: string) => void;
  onRunPack: (id: string) => void;
  onCreateProject: () => void;
  shotStatuses?: Record<string, ShotStatus>;
}) {
  const [query, setQuery] = useState("");
  const filteredShots = useMemo(() => {
    const normalized = query.trim().toLowerCase();
    if (!normalized) return project?.shots ?? [];
    return (project?.shots ?? []).filter((shot) =>
      `${shot.name} ${shot.description ?? ""} ${(shot.tags ?? []).join(" ")}`.toLowerCase().includes(normalized)
    );
  }, [project?.shots, query]);

  return (
    <aside className="project-rail">
      <div className="project-switcher">
        <label>Active repository</label>
        <div className="project-select">
          <Box size={16} />
          <select
            value={project?.manifest.id ?? ""}
            onChange={(event) => onProjectChange(event.target.value)}
            aria-label="Active project"
          >
            {projects.map((item) => (
              <option value={item.id} key={item.id}>{item.name}</option>
            ))}
          </select>
          <ChevronDown size={14} />
        </div>
      </div>

      <div className="rail-search">
        <Search size={14} />
        <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Filter shots" aria-label="Filter shots" />
        <kbd>⌘K</kbd>
      </div>

      <div className="rail-scroll">
        <div className="rail-section">
          <header>
            <span><PackageOpen size={14} /> Packs</span>
            <button type="button" title="Create project" onClick={onCreateProject}><Plus size={14} /></button>
          </header>
          <div className="rail-list rail-list--packs">
            {project?.packs.map((pack) => (
              <button type="button" key={pack.id} onClick={() => onRunPack(pack.id)}>
                <span className="rail-pack-icon"><Layers3 size={14} /></span>
                <span>
                  <strong>{pack.name}</strong>
                  <small>{pack.shotIds.length} shot{pack.shotIds.length === 1 ? "" : "s"}</small>
                </span>
                <span className="rail-play">Run</span>
              </button>
            ))}
          </div>
        </div>

        <div className="rail-section">
          <header>
            <span><Camera size={14} /> Shots</span>
            <em>{project?.shots.length ?? 0}</em>
          </header>
          <div className="rail-list">
            {filteredShots.map((shot, index) => (
              <button
                type="button"
                key={shot.id}
                className={selectedShotId === shot.id ? "is-selected" : ""}
                onClick={() => onShotChange(shot.id)}
              >
                <span className="shot-index">{String(index + 1).padStart(2, "0")}</span>
                <span>
                  <strong>{shot.name}</strong>
                  <small>{shot.composition.width}×{shot.composition.height}</small>
                </span>
                <StatusPill status={shotStatuses?.[shot.id] ?? "never-run"} label="" />
              </button>
            ))}
          </div>
        </div>
      </div>

      <footer className="project-rail__footer">
        <span className="repo-dot" />
        <div>
          <strong>{project?.manifest.id ?? "No project"}</strong>
          <small>{project?.root ?? "Register a repository"}</small>
        </div>
      </footer>
    </aside>
  );
}
