import type { ResolveSearchProviderResponse } from "../../apps/extension/src/shared/messaging-protocol.js";
import type {
  SearchChainCandidate,
  SearchChainResolution
} from "../../apps/extension/src/search/search-chain.js";

type Expect<T extends true> = T;
type Extends<A, B> = A extends B ? true : false;

type ProtocolChainElement = NonNullable<Extract<ResolveSearchProviderResponse, { ok: true }>["chain"]>[number];
type SearchChainElement = SearchChainResolution["chain"][number];

export type ProtocolChainElementExtendsSearchChainElement = Expect<
  Extends<ProtocolChainElement, SearchChainElement>
>;
export type SearchChainElementExtendsProtocolChainElement = Expect<
  Extends<SearchChainElement, ProtocolChainElement>
>;

export type ReExportedCandidateExtendsProtocolChainElement = Expect<
  Extends<SearchChainCandidate, ProtocolChainElement>
>;
export type ProtocolChainElementExtendsReExportedCandidate = Expect<
  Extends<ProtocolChainElement, SearchChainCandidate>
>;
