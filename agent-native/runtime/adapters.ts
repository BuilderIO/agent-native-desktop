import type {
  AppDeclaration,
  CallerContext,
  Credential,
  Result,
  TrustedCallerSource,
  TrustedDeclarationSource,
} from "./core.ts";
import { snapshot } from "./core.ts";

// These host-owned ports must be wired to real authorities; absence is unavailable.
export type Session = Readonly<{ environmentId: string; sessionId: string; threadId: string }>;
export interface ServerEvidence {
  resolveMcpSession(token: string): Promise<Session | undefined>;
  activeRun(threadId: string): Promise<string | null>;
  contextFor(session: Session, runId: string): Promise<Result<CallerContext>>;
  subscribe(listener: (affected: (context: CallerContext) => boolean) => void): () => void;
}
export class ServerCallerSource implements TrustedCallerSource {
  private readonly evidence: ServerEvidence | undefined;
  constructor(evidence?: ServerEvidence) {
    this.evidence = evidence;
  }
  subscribe(listener: (affected: (context: CallerContext) => boolean) => void): () => void {
    return this.evidence?.subscribe(listener) ?? (() => {});
  }
  async resolve(credential: Credential): Promise<Result<CallerContext>> {
    if (!this.evidence) return { status: "unavailable" };
    try {
      const session = await this.evidence.resolveMcpSession(credential);
      if (!session) return { status: "unauthenticated" };
      const runId = await this.evidence.activeRun(session.threadId);
      if (!runId) return { status: "revoked" };
      const result = await this.evidence.contextFor(session, runId);
      if (result.status !== "ok") return result;
      const context = snapshot(result.value);
      if (
        context.environmentId !== session.environmentId ||
        context.sessionId !== session.sessionId ||
        context.threadId !== session.threadId ||
        context.runId !== runId
      )
        return { status: "unauthenticated" };
      return { status: "ok", value: context };
    } catch {
      return { status: "unavailable" };
    }
  }
}
export interface HostDeclarationVerifier {
  // Implementations validate original native manifest and compiled first-party status, or
  // authenticate W5 manifest provenance and bind its verified identity to this context.
  verifiedDeclarations(context: CallerContext): Promise<Result<readonly AppDeclaration[]>>;
}
export class HostRegistrySource implements TrustedDeclarationSource {
  private readonly verifier: HostDeclarationVerifier | undefined;
  constructor(verifier?: HostDeclarationVerifier) {
    this.verifier = verifier;
  }
  read(context: CallerContext): Promise<Result<readonly AppDeclaration[]>> {
    return (
      this.verifier?.verifiedDeclarations(context) ?? Promise.resolve({ status: "unavailable" })
    );
  }
}

export type VerifiedManifest = Readonly<{ id: string; manifest: unknown }>;
export interface ManifestAuthority {
  // This is a host-owned compiled lookup, never an app supplied boolean.
  compiledFirstParty(context: CallerContext): Promise<Result<readonly VerifiedManifest[]>>;
  // Must verify W5 transport and bind its account, epoch and workspace to context.
  authenticatedW5(context: CallerContext): Promise<Result<readonly VerifiedManifest[]>>;
  isFirstParty(id: string): boolean;
  parseOriginalNativeManifest(raw: unknown): Readonly<{ uses: readonly string[] }>;
}
export class ValidatingManifestVerifier implements HostDeclarationVerifier {
  private readonly authority: ManifestAuthority;
  constructor(authority: ManifestAuthority) {
    this.authority = authority;
  }
  async verifiedDeclarations(context: CallerContext): Promise<Result<readonly AppDeclaration[]>> {
    try {
      const result =
        context.connection.kind === "hosted"
          ? await this.authority.authenticatedW5(context)
          : await this.authority.compiledFirstParty(context);
      if (result.status !== "ok") return result;
      const declarations: AppDeclaration[] = [];
      for (const entry of result.value) {
        if (
          !entry ||
          typeof entry.id !== "string" ||
          !entry.id.trim() ||
          !this.authority.isFirstParty(entry.id)
        )
          return { status: "invalid" };
        const parsed = this.authority.parseOriginalNativeManifest(entry.manifest);
        if (
          !Array.isArray(parsed.uses) ||
          parsed.uses.some((capability) => typeof capability !== "string" || !capability)
        )
          return { status: "invalid" };
        declarations.push(Object.freeze({ id: entry.id, uses: Object.freeze([...parsed.uses]) }));
      }
      return { status: "ok", value: Object.freeze(declarations) };
    } catch {
      return { status: "invalid" };
    }
  }
}
