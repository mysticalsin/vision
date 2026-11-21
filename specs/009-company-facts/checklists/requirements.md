# Checklist: Company facts register

- [ ] Spec, plan and tasks exist before the behaviour
- [ ] A failing test is committed before the register accepts a fact
- [ ] Value is refused when it is not in the source
- [ ] Overdue facts are listed only for the owner section, and for platform admin
- [ ] An edit keeps the previous value and the person
- [ ] The audit row does not contain the value or the source
- [ ] Migration 0015 has an up and a down file
- [ ] The screen says Company facts and does not say Proposal Studio
- [ ] Fixture names start with TEST
- [ ] No model call, no new binding, no remote migration
