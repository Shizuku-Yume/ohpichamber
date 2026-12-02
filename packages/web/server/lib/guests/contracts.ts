import type { AttachMode, GuestCapability, OhPiChamberManifest, PublicSocketBinding } from 'ohpichamber-sdk';
import type { EnterpriseBlockedCapability } from './enterprise.js';
import type { GitOrigin } from './persist.js';
export type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };
export type JsonObject = { [key: string]: JsonValue };

export type GuestPackage = Partial<Omit<OhPiChamberManifest['contributes'], 'panel' | 'background' | 'page' | 'attach' | 'statusSection'>> & {
  id: string;
  name: string;
  icon: string;
  packageRoot: string;
  entry?: string;
  entryDock?: NonNullable<OhPiChamberManifest['contributes']['panel']['dock']>;
  entrySize?: number;
  entryMobile?: true;
  backgroundEntry?: string;
  version?: string;
  engines?: OhPiChamberManifest['engines'];
  attach?: AttachMode;
  attachEntry?: string;
  pageEntry?: string;
  pageTitle?: string;
  pageMobile?: true;
  statusEntry?: string;
  statusSource?: { path: string; interval: number };
  statusTitle?: string;
  statusHeight?: number;
  statusDefaultExpanded?: boolean;
  statusRequiresProject?: boolean;
  opencodePlugin?: string | undefined;
};

export type GuestRecord = GuestPackage & {
  source?: string | undefined;
  path?: string | null | undefined;
  enabled?: boolean | undefined;
  capabilityGrants?: GuestCapability[] | undefined;
  gitOrigin?: GitOrigin | undefined;
  socketBindings?: PublicSocketBinding[] | undefined;
  revision?: number | undefined;
  storageId?: unknown;
  enterpriseBlocked?: EnterpriseBlockedCapability[] | undefined;
  folders?: string[] | undefined;
  update?: { version: string } | undefined;
};
