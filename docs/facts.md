# Company facts

Bid Pipeline keeps a register of Mantu and Amaris facts, rate cards and skills. The screen is Company facts.

A fact stores a value, the source text that contains that value, an owner section, a verified time and a review date. The review date is overdue when it is before the server clock. People who hold the owner section see those overdue facts. Platform admin sees all of them.

Changing the value keeps the previous value and the person who changed it. The verified time is cleared. The audit log records the action and the fact id. It does not record the value or the source.

A fact can fill a later draft only after it has been verified and only while the review date has not passed. This page does not fill a draft.

Nothing here calls a model. A fact is kept until someone who can manage it deletes it. Deletion is permanent.

The delete removes the fact and every previous-value row in one batch, and writes one `fact.deleted` audit row with the fact id, the actor id, the tenant id and the time. It does not store the subject, the value or the source. A deleted fact is not in the register and cannot prefill a bid.

Migration `0015_company_facts`. The down file drops only those tables. Delete does not need another migration.
