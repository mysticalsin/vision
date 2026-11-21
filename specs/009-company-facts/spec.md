# Feature Specification: Company facts register

**Feature Branch**: `009-company-facts`

**Created**: 2026-11-19

**Status**: Draft

**Input**: User description: "A person who administers Bid Pipeline, or who owns a fact, keeps Mantu and Amaris facts, rate cards and people skills. Each fact has a value, a source, an owner section, a verified time and a review date. Overdue facts are listed for their owners. An edit keeps the previous value and who changed it. The change is audited."

## Clarifications

### Session 2026-11-19

- **Q: Who is the owner?** → A: A section the person holds, such as Pricing or Solution. Platform admin can act for any section. A person is not the owner.
- **Q: When is a fact overdue?** → A: When `reviewDueAt` is earlier than the server clock. The same instant is not overdue. Verifying a fact does not move the review date.
- **Q: How long is a fact kept?** → A: OPEN (owner). This slice does not delete facts and does not invent a retention period. Rows stay until a later decision.
- **Q: What does an edit keep?** → A: The previous value, the person who changed it, and the time. The audit row records the action and the fact id. It does not record the value or the source text.
- **Q: What happens to verification when the value changes?** → A: `verifiedAt` is cleared. The new value has not been verified.

## User Scenarios & Testing

### User Story 1 - Record a company fact (Priority: P1)

An administrator, or a person who holds the owner section, adds a fact for Mantu or Amaris. It is a company fact, a rate card, or a person's skill. The value is a span of the source. The fact names its owner section, when it was verified, and when it must be reviewed.

**Why this priority**: A later draft can cite only what this register holds.

**Independent Test**: Create one fact, one rate card and one skill, and refuse a value that is not in its source.

**Acceptance Scenarios**:

1. **Given** an administrator, **When** they save a Mantu fact whose source contains the value, **Then** the fact is stored with that value, source, owner section, verified time and review date.
2. **Given** a value that does not occur in the source, **When** they save, **Then** nothing is stored.
3. **Given** a person who does not hold `bid`, **When** they open the register, **Then** the answer is 404.

### User Story 2 - See overdue facts (Priority: P1)

A person sees the facts whose review date has passed and whose owner section they hold. An administrator sees every overdue fact. A fact owned by another section is not in their list.

**Why this priority**: A stale rate or skill must surface for the section that owns it.

**Independent Test**: One fact due in the past and one due in the future, read by the owner and by another section.

**Acceptance Scenarios**:

1. **Given** a Pricing fact whose review date is before now, **When** Pricing opens the register, **Then** that fact is listed under Overdue.
2. **Given** the same fact, **When** Solution opens the register, **Then** it is not listed for them.

### User Story 3 - Edit without losing the previous value (Priority: P1)

An edit by the owner section, or by an administrator, stores the previous value and who changed it. Someone who does not hold the owner section is refused.

**Why this priority**: A cited value has to remain explainable after it changes.

**Independent Test**: Change a value, read the previous value and the person, and refuse the same edit from another section.

**Acceptance Scenarios**:

1. **Given** a stored fact, **When** the owner changes the value, **Then** the previous value and that person are kept, and `verifiedAt` is cleared.
2. **Given** a person without the owner section and without platform admin, **When** they edit, **Then** the answer is 404, the same body as an unknown id, and the value is unchanged.
3. **Given** the edit, **When** the audit log is read, **Then** it names the action and the fact, and it does not contain the value or the source.

### Edge Cases

- The same company, kind and subject cannot be stored twice.
- A company other than Mantu or Amaris is refused.
- A kind other than fact, rate card or skill is refused.
- An unknown owner section is refused.
- A review date in the past is stored and is overdue immediately.
- Verifying again sets `verifiedAt` to the later time and does not add a value revision.

## Requirements

### Functional Requirements

- **FR-001**: The register holds facts for Mantu and Amaris only.
- **FR-002**: Each fact is one of fact, rate card, or skill, and stores value, source, owner section, `verifiedAt` and `reviewDueAt`.
- **FR-003**: The value must occur in the source. The check is the same in the domain and in the database.
- **FR-004**: Overdue means `reviewDueAt` is before the server clock. The list contains only facts whose owner section the caller holds, unless the caller holds platform admin.
- **FR-005**: Creating, editing and verifying require the owner section or platform admin. The caller must also hold `bid`, or the route is 404.
- **FR-006**: A value change stores the previous value, the person and the time, and clears `verifiedAt`.
- **FR-007**: Create, update and verify write an audit row with the action and the fact id. The row does not contain the value or the source.
- **FR-008**: The screen is part of Bid Pipeline. It is labelled Company facts. It does not say Proposal Studio, and it does not name a hosting provider.
- **FR-009**: Names in fixtures and screenshots start with TEST. Mantu and Amaris are the two companies the register is for, not sample customers.

### Key Entities

- **Fact**: One current value for a company, a kind and a subject.
- **Revision**: The previous value, who changed it, and when.
- **Owner section**: The section that may change and verify the fact.

## Success Criteria

### Measurable Outcomes

- **SC-001**: An administrator can record a fact, a rate card and a skill, and see each with its source and review date.
- **SC-002**: A person sees an overdue fact only when they hold its owner section, or they hold platform admin.
- **SC-003**: After an edit, the previous value and the person are still available, and the audit row does not contain the value.

## Assumptions

- The access engine from migration 0010 is the only permission check. This feature does not add a section.
- Migration 0015 creates the tables. 0012 and 0013 belong to another change. 0014 belongs to retention. This feature does not use those numbers.
- No model is called. No new infrastructure is added.
- Retention of a fact is OPEN (owner). This slice does not purge facts.
