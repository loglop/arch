/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_ARCH_MODE?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
