# React fine-grained execution

This context names how idiomatic React code is divided between React execution and fine-grained compiled execution while preserving observable behavior.

## Language

**Ownership plan**:
The canonical record of declaration owners, crossing contracts, and their causes.
_Avoid_: Mode map, compiler graph

**Execution owner**:
The runtime—React or compiled—responsible for a declaration.
_Avoid_: Mode, implementation

**Value knowledge**:
Whether a crossing value has a known semantic role or remains opaque. It is independent of execution owner.
_Avoid_: Value mode, owner

**Crossing contract**:
The value role and transfer strategy for one edge between owners or semantic regions.
_Avoid_: Boundary mode, implicit conversion

**Compatibility edge**:
A crossing that preserves behavior without transferring unrelated declarations.
_Avoid_: Bailout module, compatibility mode

**Cause set**:
The finite minimal facts sufficient to explain one ownership, compatibility, or refusal decision.
_Avoid_: Warning list, diagnostic text

**React-owned slot**:
A React-renderable value whose position is selected without changing its React ownership.
_Avoid_: Nested root, rendered HTML slot

**Ownership detach**:
The point at which a deleting region ceases to own its host region.
_Avoid_: Unmount phase
