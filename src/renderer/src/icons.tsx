// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
import { ArrowDown, ArrowRight, ArrowUp, Box, Check, ChevronDown, ChevronLeft, ChevronRight, Columns3, Copy, Download, EllipsisVertical, ExternalLink, Folder, Grid2X2, HardDrive, Layers, ListFilter, Pencil, Play, Plus, RefreshCw, Search, Server, Settings, Square, Tag, Terminal, Trash2, Upload, UserRound, Wrench, X } from 'lucide-react';

const icons = {
  grid: Grid2X2,
  box: Box,
  layers: Layers,
  disk: HardDrive,
  download: Download,
  upload: Upload,
  tag: Tag,
  search: Search,
  refresh: RefreshCw,
  play: Play,
  edit: Pencil,
  stop: Square,
  external: ExternalLink,
  arrow: ArrowRight,
  server: Server,
  trash: Trash2,
  copy: Copy,
  settings: Settings,
  columns: Columns3,
  sortDescending: ArrowDown,
  sortAscending: ArrowUp,
  filter: ListFilter,
  check: Check,
  close: X,
  chevronDown: ChevronDown,
  chevronLeft: ChevronLeft,
  chevronRight: ChevronRight,
  plus: Plus,
  terminal: Terminal,
  wrench: Wrench,
  user: UserRound,
  more: EllipsisVertical,
  folder: Folder
};

export function Icon({ name }: { name: keyof typeof icons }) {
  const Component = icons[name];
  return <Component aria-hidden="true" />;
}
