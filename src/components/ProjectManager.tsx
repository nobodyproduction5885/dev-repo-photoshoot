import { useMemo } from "react";
import {
  Box,
  ExternalLink,
  FileCode2,
  FolderGit2,
  Globe2,
  PackageOpen,
  Trash2
} from "lucide-react";
import type { LoadedProject, ProjectSummary } from "../shared/types";
import { StatusPill } from "./Status";

export function ProjectManager({
  projects,
  selected,
  onSelect,
  onCreate,
  onUnregister
}: {
  projects: ProjectSummary[];
  selected?: LoadedProject;
  onSelect: (id: string) => void;
  onCreate: () => void;
  onUnregister: (id: string) => void;
}) {
  const config = useMemo(
    () => selected ? JSON.stringify(selected.manifest, null, 2) : "",
    [selected]
  );

  return (
    <section className="projects-view">
      <header className="view-header">
        <div>
          <span className="section-kicker">Workspace</span>
          <h2>Repository projects</h2>
          <p>Each project keeps its scenes, shot recipes, packs, and approved metadata beside its source.</p>
        </div>
        <button type="button" className="primary-button" onClick={onCreate}>
          <FolderGit2 size={15} />
          Add repository
        </button>
      </header>

      <div className="projects-layout">
        <div className="project-table">
          <div className="project-table__head">
            <span>Project</span>
            <span>Shots</span>
            <span>State</span>
            <span />
          </div>
          {projects.map((project) => (
            <button
              type="button"
              className={selected?.manifest.id === project.id ? "project-record is-selected" : "project-record"}
              key={project.id}
              onClick={() => onSelect(project.id)}
            >
              <span className="project-record__name">
                <i><Box size={17} /></i>
                <span>
                  <strong>{project.name}</strong>
                  <small>{project.root}</small>
                </span>
              </span>
              <span>{project.shotCount}</span>
              <StatusPill status={project.status} />
              <ExternalLink size={14} />
            </button>
          ))}
        </div>

        <aside className="project-detail-panel">
          {selected ? (
            <>
              <header>
                <div>
                  <span className="project-detail-icon"><Box size={20} /></span>
                  <div>
                    <h3>{selected.manifest.name}</h3>
                    <p>{selected.manifest.description}</p>
                  </div>
                </div>
                {selected.manifest.id !== "demo-dashboard" ? (
                  <button type="button" className="danger-icon" onClick={() => onUnregister(selected.manifest.id)} title="Unregister project">
                    <Trash2 size={15} />
                  </button>
                ) : null}
              </header>

              <div className="project-fact-grid">
                <div><Globe2 size={15} /><span>Target<strong>{selected.manifest.target.kind}</strong></span></div>
                <div><PackageOpen size={15} /><span>Packs<strong>{selected.packs.length}</strong></span></div>
                <div><FileCode2 size={15} /><span>Scenes<strong>{selected.scenes.length}</strong></span></div>
                <div><Box size={15} /><span>Shots<strong>{selected.shots.length}</strong></span></div>
              </div>

              <section className="config-preview">
                <header>
                  <span><FileCode2 size={14} /> project.json</span>
                  <code>.photoshoot/project.json</code>
                </header>
                <pre>{config}</pre>
              </section>
            </>
          ) : (
            <div className="panel-empty">Select a registered project.</div>
          )}
        </aside>
      </div>
    </section>
  );
}
