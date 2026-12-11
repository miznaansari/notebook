"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  Folder,
  Plus,
  Search,
  CheckSquare,
  FileText,
  HelpCircle,
  Calendar,
  Layers,
  Archive,
  ArchiveRestore,
  ChevronRight,
  ChevronUp,
  ChevronDown,
  GripVertical,
  Sparkles,
  BookOpen,
  LogOut,
  User as UserIcon,
  X,
  Loader2,
  ClipboardList,
  RefreshCw,
  CloudOff,
  CalendarDays,
  Pin,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import { toast } from "sonner";
import type { SyncState } from "@/lib/local-db/sync";
import { DAILY_BRIEF_ID } from "@/lib/last-open";

export interface ProjectSummary {
  id: string;
  name: string;
  clientName?: string | null;
  description?: string | null;
  color: string;
  icon: string;
  isArchived: boolean;
  orderIndex?: number;
  notesCount: number;
  questionsCount: number;
  meetingsCount: number;
  tasksCount: number;
  pendingQuestionsCount: number;
  forNextMeetingCount: number;
  pendingTasksCount: number;
}

export interface SidebarNote {
  id: string;
  title: string;
  isPinned?: boolean;
  createdAt?: string;
  updatedAt?: string;
}

// Notes listed before "Show all"
const NOTES_PREVIEW_COUNT = 8;

interface SidebarProps {
  user: { id: string; name: string; email: string } | null;
  projects: ProjectSummary[];
  selectedProjectId: string | null;
  onSelectProject: (id: string) => void;
  onNewProject: () => void;
  onOpenWorkSummary?: () => void;
  syncState?: SyncState;
  onSyncNow?: () => void;
  // Return false to cancel logout (e.g. the user keeps unsynced changes)
  prepareLogout?: () => Promise<boolean>;
  // After the server session ends: clear this device's copy
  onLoggedOut?: () => Promise<void>;
  onArchiveProject?: (id: string, newStatus?: boolean) => void;
  onReorderProjects?: (updatedProjects: ProjectSummary[]) => void;
  archivingProjectId?: string | null;
  // The selected project's notes, listed on mobile for quick switching
  notes?: SidebarNote[];
  // The open note's id, or DAILY_BRIEF_ID
  openNoteId?: string | null;
  onSelectNote?: (noteId: string) => void;
  onNewNote?: () => void;
  isOpen: boolean;
  onCloseMobile: () => void;
}

export function Sidebar({
  user,
  projects,
  selectedProjectId,
  onSelectProject,
  onNewProject,
  onOpenWorkSummary,
  syncState,
  onSyncNow,
  prepareLogout,
  onLoggedOut,
  onArchiveProject,
  onReorderProjects,
  archivingProjectId,
  notes,
  openNoteId,
  onSelectNote,
  onNewNote,
  isOpen,
  onCloseMobile,
}: SidebarProps) {
  const router = useRouter();
  const [searchQuery, setSearchQuery] = React.useState("");
  const [showArchived, setShowArchived] = React.useState(false);
  const [isLoggingOut, setIsLoggingOut] = React.useState(false);
  const [showAllNotes, setShowAllNotes] = React.useState(false);

  // Same order as the Notes tab: pinned first, then most recently edited
  const sortedNotes = React.useMemo(
    () =>
      [...(notes ?? [])].sort((a, b) => {
        if (a.isPinned !== b.isPinned) return a.isPinned ? -1 : 1;
        const timeA = new Date(a.updatedAt || a.createdAt || 0).getTime();
        const timeB = new Date(b.updatedAt || b.createdAt || 0).getTime();
        return timeB - timeA;
      }),
    [notes]
  );
  const visibleNotes = showAllNotes ? sortedNotes : sortedNotes.slice(0, NOTES_PREVIEW_COUNT);
  const selectedProject = projects.find((p) => p.id === selectedProjectId);

  const pickNote = (noteId: string) => {
    onSelectNote?.(noteId);
    onCloseMobile();
  };

  // Drag and drop reordering state
  const [draggedProjectId, setDraggedProjectId] = React.useState<string | null>(null);
  const [dragOverProjectId, setDragOverProjectId] = React.useState<string | null>(null);

  const handleLogout = async () => {
    setIsLoggingOut(true);
    try {
      if (prepareLogout && !(await prepareLogout())) return;
      await fetch("/api/auth/logout", { method: "POST" });
      await onLoggedOut?.();
      toast.success("Logged out successfully");
      router.push("/login");
      router.refresh();
    } catch (err) {
      toast.error("Failed to log out");
    } finally {
      setIsLoggingOut(false);
    }
  };

  const isReorderingAllowed = !searchQuery;

  const handleReorder = (draggedId: string, targetId: string) => {
    if (!onReorderProjects || draggedId === targetId) return;

    const list = [...projects];
    const draggedIdx = list.findIndex((p) => p.id === draggedId);
    const targetIdx = list.findIndex((p) => p.id === targetId);

    if (draggedIdx === -1 || targetIdx === -1) return;

    const [draggedItem] = list.splice(draggedIdx, 1);
    list.splice(targetIdx, 0, draggedItem);

    const updatedProjects = list.map((p, idx) => ({
      ...p,
      orderIndex: idx,
    }));

    onReorderProjects(updatedProjects);
  };

  const handleMoveProject = (id: string, direction: "up" | "down", e: React.MouseEvent) => {
    e.stopPropagation();
    if (!onReorderProjects) return;

    const currIndex = filteredProjects.findIndex((p) => p.id === id);
    if (currIndex === -1) return;

    const targetIndex = direction === "up" ? currIndex - 1 : currIndex + 1;
    if (targetIndex < 0 || targetIndex >= filteredProjects.length) return;

    const targetProject = filteredProjects[targetIndex];
    handleReorder(id, targetProject.id);
  };

  const filteredProjects = projects.filter((p) => {
    const matchesSearch =
      p.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
      (p.clientName && p.clientName.toLowerCase().includes(searchQuery.toLowerCase()));
    const matchesArchive = showArchived ? p.isArchived : !p.isArchived;
    return matchesSearch && matchesArchive;
  });

  return (
    <>
      {/* Mobile Backdrop */}
      {isOpen && (
        <div
          className="fixed inset-0 z-40 bg-[#111827]/60 md:hidden"
          onClick={onCloseMobile}
        />
      )}

      {/* Sidebar Container */}
      <aside
        className={cn(
          "fixed md:static inset-y-0 left-0 z-40 w-72 sm:w-80 h-screen max-md:h-dvh bg-[#F3F4F6] border-r-2 border-gray-200 flex flex-col transition-transform duration-200 ease-in-out md:translate-x-0 shrink-0 select-none",
          isOpen ? "translate-x-0" : "-translate-x-full"
        )}
      >
        {/* Top Brand Logo Section */}
        <div className="p-4 border-b-2 border-gray-200 bg-white flex items-center justify-between gap-2">
          <Link href="/workspace" className="flex items-center gap-2.5 group min-w-0">
            <div className="h-9 w-9 rounded-md bg-[#3B82F6] flex items-center justify-center text-white transition-transform duration-200 group-hover:scale-105 shrink-0">
              <BookOpen className="w-5 h-5" strokeWidth={2.5} />
            </div>
            <div className="min-w-0">
              <span className="text-base font-extrabold tracking-tight text-gray-900 block leading-tight truncate">
                NOTEPAD<span className="text-[#3B82F6]">.HUB</span>
              </span>
              <span className="text-[10px] max-md:text-xs font-bold text-gray-400 tracking-wider uppercase block truncate">
                AI Project Workspace
              </span>
            </div>
          </Link>

          {/* Close button on mobile */}
          <button
            onClick={onCloseMobile}
            className="md:hidden max-md:inline-flex max-md:items-center max-md:justify-center max-md:min-h-11 max-md:min-w-11 p-1.5 rounded-md hover:bg-gray-100 text-gray-500 hover:text-gray-900 transition"
            aria-label="Close sidebar"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Action & Search Bar */}
        <div className="p-3 border-b-2 border-gray-200 bg-white space-y-2">
          <Button
            variant="primary"
            size="sm"
            onClick={onNewProject}
            className="w-full gap-1.5 text-xs h-9 justify-center shadow-none"
          >
            <Plus className="w-4 h-4" strokeWidth={3} />
            <span>New Project</span>
          </Button>

          {onOpenWorkSummary && (
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                onOpenWorkSummary();
                onCloseMobile();
              }}
              className="w-full gap-1.5 text-xs h-9 justify-center shadow-none bg-blue-50 text-[#2563EB] hover:bg-blue-100"
              title="Today's points from every project's Daily Brief"
            >
              <ClipboardList className="w-4 h-4" />
              <span>Today&apos;s Work Summary</span>
            </Button>
          )}

          {/* Search Input */}
          <div className="relative">
            <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-gray-400" />
            <input
              type="text"
              placeholder="Search projects..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full h-8 max-md:min-h-11 max-md:pr-3 pl-8 pr-2.5 rounded-md bg-[#F3F4F6] text-sm font-medium text-gray-900 placeholder:text-gray-400 border-2 border-transparent outline-none focus:bg-white focus:border-[#3B82F6] transition-all"
            />
          </div>
        </div>

        {/* Project List */}
        <div className="flex-1 overflow-y-auto p-2.5 space-y-1.5">
          {/* The open project's notes, mobile only (on larger screens the Notes tab lists them
              beside the editor), so switching notes doesn't mean going back to the list */}
          {notes && onSelectNote && (
            <div className="md:hidden pb-2.5 mb-1 border-b-2 border-gray-200 space-y-1">
              <div className="px-2 py-1 flex items-center justify-between gap-2">
                <div className="min-w-0 flex items-baseline gap-1.5">
                  <span className="text-[11px] max-md:text-xs font-extrabold uppercase tracking-wider text-gray-500 shrink-0">
                    Notes ({notes.length})
                  </span>
                  {selectedProject && (
                    <span className="text-[11px] max-md:text-xs font-semibold text-gray-400 truncate">{selectedProject.name}</span>
                  )}
                </div>
                {onNewNote && (
                  <button
                    type="button"
                    onClick={() => {
                      onNewNote();
                      onCloseMobile();
                    }}
                    className="shrink-0 inline-flex items-center gap-1 px-2 py-1.5 max-md:min-h-11 max-md:px-3 rounded-md text-xs font-bold text-[#3B82F6] hover:bg-blue-50 active:bg-blue-100 transition cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" strokeWidth={3} />
                    <span>New</span>
                  </button>
                )}
              </div>

              <SidebarNoteRow
                label="Daily Brief"
                icon={<CalendarDays className="w-4 h-4 text-[#3B82F6] shrink-0" strokeWidth={2.4} />}
                isOpen={openNoteId === DAILY_BRIEF_ID}
                onClick={() => pickNote(DAILY_BRIEF_ID)}
              />
              {visibleNotes.map((note) => (
                <SidebarNoteRow
                  key={note.id}
                  label={note.title || "Untitled Note"}
                  icon={
                    note.isPinned ? (
                      <Pin className="w-4 h-4 text-[#F59E0B] fill-[#F59E0B] shrink-0" />
                    ) : (
                      <FileText className="w-4 h-4 text-gray-400 shrink-0" />
                    )
                  }
                  isOpen={note.id === openNoteId}
                  onClick={() => pickNote(note.id)}
                />
              ))}

              {sortedNotes.length > NOTES_PREVIEW_COUNT && (
                <button
                  type="button"
                  onClick={() => setShowAllNotes((v) => !v)}
                  className="w-full flex items-center justify-center gap-1 px-2 py-2 max-md:min-h-11 rounded-md text-xs font-bold text-gray-500 hover:bg-white/70 transition cursor-pointer"
                >
                  <ChevronDown className={cn("w-3.5 h-3.5 transition-transform", showAllNotes && "rotate-180")} />
                  <span>{showAllNotes ? "Show fewer" : `Show all ${sortedNotes.length} notes`}</span>
                </button>
              )}
            </div>
          )}

          <div className="px-2 py-1 flex items-center justify-between text-[11px] max-md:text-xs font-extrabold uppercase tracking-wider text-gray-500">
            <span>Projects ({projects.filter((p) => !p.isArchived).length})</span>
            {showArchived && <span className="text-[10px] max-md:text-xs text-amber-600 font-bold">Archived</span>}
          </div>

          {filteredProjects.length === 0 ? (
            <div className="p-6 text-center bg-white rounded-lg border-2 border-dashed border-gray-300">
              <Folder className="w-7 h-7 text-gray-400 mx-auto mb-1.5" />
              <p className="text-xs font-bold text-gray-600">No projects found</p>
              <p className="text-[11px] max-md:text-xs text-gray-400 mt-0.5">
                {searchQuery ? "Try a different search" : "Click New Project to start"}
              </p>
            </div>
          ) : (
            filteredProjects.map((project, projectIndex) => {
              const isSelected = project.id === selectedProjectId;
              const isBeingDragged = draggedProjectId === project.id;
              const isDragTarget = dragOverProjectId === project.id;
              const isFirst = projectIndex === 0;
              const isLast = projectIndex === filteredProjects.length - 1;

              return (
                <div
                  key={project.id}
                  draggable={isReorderingAllowed}
                  onDragStart={(e) => {
                    if (!isReorderingAllowed) return;
                    setDraggedProjectId(project.id);
                    e.dataTransfer.setData("text/plain", project.id);
                    e.dataTransfer.effectAllowed = "move";
                  }}
                  onDragOver={(e) => {
                    if (!isReorderingAllowed || !draggedProjectId) return;
                    e.preventDefault();
                    e.dataTransfer.dropEffect = "move";
                    if (dragOverProjectId !== project.id) {
                      setDragOverProjectId(project.id);
                    }
                  }}
                  onDragLeave={() => {
                    if (dragOverProjectId === project.id) {
                      setDragOverProjectId(null);
                    }
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    if (draggedProjectId && draggedProjectId !== project.id) {
                      handleReorder(draggedProjectId, project.id);
                    }
                    setDraggedProjectId(null);
                    setDragOverProjectId(null);
                  }}
                  onDragEnd={() => {
                    setDraggedProjectId(null);
                    setDragOverProjectId(null);
                  }}
                  onClick={() => {
                    onSelectProject(project.id);
                    onCloseMobile();
                  }}
                  className={cn(
                    "group relative p-3 rounded-lg cursor-pointer transition-all duration-200 select-none border-2",
                    isSelected
                      ? "bg-white border-l-4 border-l-[#3B82F6] border-t-transparent border-r-transparent border-b-transparent text-gray-900 shadow-xs"
                      : "bg-white/60 hover:bg-white border-transparent text-gray-700 hover:scale-[1.01]",
                    isBeingDragged && "opacity-30 scale-[0.98] border-dashed border-blue-400 bg-blue-50/40",
                    isDragTarget && "border-t-4 border-t-[#3B82F6] bg-blue-50/40 shadow-sm"
                  )}
                >
                  <div className="flex items-start justify-between gap-2 max-md:flex-wrap">
                    <div className="flex items-center gap-1.5 min-w-0">
                      {/* Drag handle */}
                      {isReorderingAllowed && (
                        <div
                          className="text-gray-300 group-hover:text-gray-600 cursor-grab active:cursor-grabbing p-0.5 -ml-1 shrink-0 transition opacity-0 group-hover:opacity-100 [@media(hover:none)]:hidden"
                          title="Drag to rearrange project order"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <GripVertical className="w-3.5 h-3.5" />
                        </div>
                      )}
                      <span
                        className="w-2.5 h-2.5 rounded-full shrink-0"
                        style={{ backgroundColor: project.color || "#3B82F6" }}
                      />
                      <div className="min-w-0">
                        <p className={cn("text-xs font-bold truncate leading-tight", isSelected ? "text-[#3B82F6]" : "text-gray-900")}>
                          {project.name}
                        </p>
                        {project.clientName && (
                          <p className="text-[10px] max-md:text-xs font-semibold text-gray-500 truncate mt-0.5">
                            {project.clientName}
                          </p>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center gap-0.5 max-md:gap-1 shrink-0">
                      {/* Quick Move Up/Down Buttons */}
                      {isReorderingAllowed && onReorderProjects && filteredProjects.length > 1 && (
                        <div className="flex items-center opacity-0 group-hover:opacity-100 [@media(hover:none)]:opacity-100 transition-opacity duration-150 mr-0.5">
                          <button
                            type="button"
                            disabled={isFirst}
                            onClick={(e) => handleMoveProject(project.id, "up", e)}
                            title="Move project up"
                            className="p-1 max-md:inline-flex max-md:items-center max-md:justify-center max-md:min-h-11 max-md:min-w-11 rounded text-gray-400 hover:text-gray-900 hover:bg-gray-100 disabled:opacity-20 disabled:hover:bg-transparent disabled:cursor-not-allowed cursor-pointer transition"
                          >
                            <ChevronUp className="w-3.5 h-3.5 max-md:w-5 max-md:h-5" />
                          </button>
                          <button
                            type="button"
                            disabled={isLast}
                            onClick={(e) => handleMoveProject(project.id, "down", e)}
                            title="Move project down"
                            className="p-1 max-md:inline-flex max-md:items-center max-md:justify-center max-md:min-h-11 max-md:min-w-11 rounded text-gray-400 hover:text-gray-900 hover:bg-gray-100 disabled:opacity-20 disabled:hover:bg-transparent disabled:cursor-not-allowed cursor-pointer transition"
                          >
                            <ChevronDown className="w-3.5 h-3.5 max-md:w-5 max-md:h-5" />
                          </button>
                        </div>
                      )}

                      {onArchiveProject && (
                        <button
                          type="button"
                          disabled={archivingProjectId === project.id}
                          onClick={(e) => {
                            e.stopPropagation();
                            onArchiveProject(project.id, !project.isArchived);
                          }}
                          title={
                            archivingProjectId === project.id
                              ? (project.isArchived ? "Restoring project..." : "Archiving project...")
                              : (project.isArchived ? "Restore Project from Archive" : "Archive Project")
                          }
                          className={cn(
                            "p-1 max-md:inline-flex max-md:items-center max-md:justify-center max-md:min-h-11 max-md:min-w-11 rounded transition cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed",
                            archivingProjectId === project.id
                              ? "opacity-100 text-amber-600"
                              : project.isArchived
                                ? "text-amber-600 hover:bg-amber-100 opacity-90 hover:opacity-100"
                                : "text-gray-400 hover:text-amber-600 hover:bg-gray-200/80 opacity-0 group-hover:opacity-100 [@media(hover:none)]:opacity-100"
                          )}
                        >
                          {archivingProjectId === project.id ? (
                            <Loader2 className="w-3.5 h-3.5 max-md:w-5 max-md:h-5 animate-spin text-amber-600" />
                          ) : project.isArchived ? (
                            <ArchiveRestore className="w-3.5 h-3.5 max-md:w-5 max-md:h-5" />
                          ) : (
                            <Archive className="w-3.5 h-3.5 max-md:w-5 max-md:h-5" />
                          )}
                        </button>
                      )}
                      <ChevronRight
                        className={cn(
                          "w-3.5 h-3.5 shrink-0 transition-transform duration-200",
                          isSelected ? "text-[#3B82F6] translate-x-0.5" : "text-gray-300 group-hover:text-gray-600"
                        )}
                      />
                    </div>
                  </div>

                  {/* Badges / Counters */}
                  <div className="flex items-center gap-1 mt-2 pt-1.5 border-t border-gray-100 flex-wrap text-[10px] max-md:text-[11px] font-bold">
                    <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-gray-100 text-gray-600">
                      <FileText className="w-2.5 h-2.5" />
                      {project.notesCount}
                    </span>

                    <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-blue-50 text-[#1D4ED8]">
                      <HelpCircle className="w-2.5 h-2.5" />
                      {project.questionsCount}
                    </span>

                    {project.pendingQuestionsCount > 0 && (
                      <span className="inline-flex items-center px-1.5 py-0.5 rounded bg-amber-100 text-[#92400E]">
                        {project.pendingQuestionsCount} Pending
                      </span>
                    )}

                    {project.forNextMeetingCount > 0 && (
                      <span className="inline-flex items-center px-1.5 py-0.5 rounded bg-emerald-100 text-[#065F46]">
                        {project.forNextMeetingCount} Next Meet
                      </span>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* Bottom User Profile & Logout Section */}
        <div className="p-3 border-t-2 border-gray-200 bg-white space-y-2">
          {/* Archived toggle */}
          <button
            onClick={() => setShowArchived(!showArchived)}
            className="w-full flex items-center justify-between px-2.5 py-1.5 max-md:min-h-11 rounded-md hover:bg-gray-100 text-xs font-bold text-gray-600 transition cursor-pointer"
          >
            <div className="flex items-center gap-1.5">
              <Archive className="w-3.5 h-3.5 text-gray-400" />
              <span>{showArchived ? "Active Projects" : "Archived Projects"}</span>
            </div>
            {projects.filter((p) => p.isArchived).length > 0 && (
              <Badge variant="secondary" className="text-[10px] max-md:text-[11px] py-0 px-1">
                {projects.filter((p) => p.isArchived).length}
              </Badge>
            )}
          </button>

          {syncState && <SyncIndicator state={syncState} onSyncNow={onSyncNow} />}

          {/* User & Logout Bar */}
          {user && (
            <div className="pt-2 border-t border-gray-100 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <div className="h-8 w-8 rounded-md bg-[#10B981] text-white flex items-center justify-center font-bold text-xs shrink-0 select-none">
                  {user.name.charAt(0).toUpperCase()}
                </div>
                <div className="min-w-0">
                  <span className="text-xs font-bold text-gray-900 block truncate leading-tight">
                    {user.name}
                  </span>
                  <span className="text-[10px] max-md:text-xs text-gray-500 font-medium block truncate leading-tight">
                    {user.email}
                  </span>
                </div>
              </div>

              <button
                onClick={handleLogout}
                disabled={isLoggingOut}
                title="Logout"
                className="p-1.5 max-md:inline-flex max-md:items-center max-md:justify-center max-md:min-h-11 max-md:min-w-11 rounded-md hover:bg-red-50 text-gray-500 hover:text-red-600 transition shrink-0 cursor-pointer"
              >
                <LogOut className="w-4 h-4" />
              </button>
            </div>
          )}
        </div>
      </aside>
    </>
  );
}

function SidebarNoteRow({
  label,
  icon,
  isOpen,
  onClick,
}: {
  label: string;
  icon: React.ReactNode;
  isOpen: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-current={isOpen ? "page" : undefined}
      className={cn(
        "w-full flex items-center gap-2 px-2.5 py-2.5 max-md:min-h-11 rounded-lg text-left border-l-4 transition-colors cursor-pointer",
        isOpen
          ? "bg-white border-l-[#3B82F6] text-[#3B82F6] shadow-xs"
          : "bg-white/60 border-l-transparent text-gray-800 hover:bg-white active:bg-white"
      )}
    >
      {icon}
      <span className="text-sm font-semibold truncate leading-tight">{label}</span>
    </button>
  );
}

function formatSyncedAgo(iso: string | null): string {
  if (!iso) return "not yet";
  const seconds = Math.round((Date.now() - Date.parse(iso)) / 1000);
  if (seconds < 45) return "just now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short" });
}

// Notes live on this device and sync in the background; this line says how current they are
function SyncIndicator({ state, onSyncNow }: { state: SyncState; onSyncNow?: () => void }) {
  const label =
    state.status === "syncing"
      ? "Syncing…"
      : state.status === "offline"
        ? "Offline · changes saved on this device"
        : state.status === "error"
          ? "Sync failed · will retry"
          : `Synced ${formatSyncedAgo(state.lastSyncedAt)}`;

  return (
    <button
      type="button"
      onClick={onSyncNow}
      disabled={state.status === "syncing"}
      title="Sync now"
      className="w-full flex items-center gap-1.5 px-2.5 py-1 max-md:min-h-11 rounded-md hover:bg-gray-100 text-[11px] max-md:text-xs font-semibold text-gray-500 transition cursor-pointer disabled:cursor-default"
    >
      {state.status === "offline" ? (
        <CloudOff className="w-3.5 h-3.5 text-amber-500 shrink-0" />
      ) : (
        <RefreshCw
          className={cn(
            "w-3.5 h-3.5 shrink-0",
            state.status === "syncing" && "animate-spin text-[#3B82F6]",
            state.status === "error" && "text-red-500",
            state.status === "idle" && "text-emerald-500"
          )}
        />
      )}
      <span className="truncate">{label}</span>
    </button>
  );
}
