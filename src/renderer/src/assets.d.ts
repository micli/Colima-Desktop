// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
declare module '*.css';

declare module '*.png' {
  const url: string;
  export default url;
}

declare const __ABOUT_INFO__: {
  version: string;
  copyright: string;
  libraries: readonly { name: string; version: string; license: string }[];
};
