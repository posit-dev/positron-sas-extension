---
name: sas-clinical-administration
description: >
  Administering SAS Clinical Acceleration (CA) from Positron: creating
  organizations, business units, projects and studies, closing and deleting
  them, who has access (members, roles, groups, permissions, owner), and the
  Clinical Administration view. Use when the user asks to set up or change the
  Clinical Repository structure or who can see and change what in it.
  Triggers: "new organization", "new study", "create a study", "close a
  study", "delete a context", "who has access", "add a member", "role",
  "Manage State", "Manage Roles", "permissions on a study", "change the
  owner", "access report", "study template", "no privileges in a new
  context".
---

# Administering SAS Clinical Acceleration in Positron

These actions live in the **Clinical Repository** and **Clinical Administration**
views of the SAS extension. They are mouse and menu driven: there are no
commands to run from a tool, so guide the user through the steps and say what
each one does. The server enforces every rule; if it refuses something, the
extension shows the server's reason in plain words.

## Where to find what

Say exactly where something is shown; don't guess:

- **Members of a context** (users and groups): **Manage Members...** on the
  context, or the **Members** row of **Clinical Repository Properties**.
  **Manage Members...** shows and changes membership only; it does not show
  roles or privileges.
- **Roles** (with their privileges and members) and **groups**: the **Clinical
  Administration** view, for the context selected in the Clinical Repository.
  Administrators only.
- **What the user may do in a context**: **Clinical Repository Properties >
  Your privileges**.
- **Who can see and change what, in one page**: **Show Access Report...**
  (administrators).

## Who sees what

- **Administrators** are members of the `ClinicalAdministrators` group. The
  extension reads that from the SAS Viya sign-in. Only administrators see
  **New Context...** in the repository's title bar, **Delete Context for
  Good...**, **Edit Permissions...**, **Change Owner...**, **Show Access
  Report...** and the **Clinical Administration** view.
- Everyone with write access to a context sees **New Context...** inside it,
  **Close Context...** / **Reopen Context...**, **Manage Members...** and **New
  Context from Template...**. What they may actually do depends on the
  **privileges** a role gives them in that context.
- If an item is missing from the menu, the user is not an administrator or
  lacks write permission there. **Clinical Repository Properties > Your
  privileges** lists what they hold.

## The structure

The server decides what can go where. In a standard installation:

- the top level holds **organizations** and **business units**
- an organization holds projects, and a project holds analyses
- a business unit holds therapeutic areas and drugs; a drug holds indications;
  an indication holds studies; a study holds deliveries
- every context also holds folders and files

**New Context...** offers only the kinds the server allows in the selected
place. A study cannot be created straight inside an organization in that
layout: it goes under an indication.

## Things that surprise people

- **A new context has no roles**, so nobody holds any privilege in it, not even
  the person who created it. The message after **New Context...** offers **Add a
  Manager Role** (a role with every privilege, with the user as its member).
  Without a role, closing the context fails for lack of **Manage State**.
- **Only members of the context above can be added to a context inside it.**
  To give someone access to a project, add them to its organization first, then
  to the project. An empty list in **Manage Members...** usually means this.
- **Only members of a context can hold a role** there. Add people with **Manage
  Members...** first, then **Add Members...** on the role.
- **Closing a context closes the contexts inside it.** Reopening asks whether to
  reopen those too; if not, they stay closed, and a closed context inside blocks
  deleting the context around it.
- **Deleting a context is permanent.** There is no recycle bin for contexts. It
  takes the folders, files, roles and groups with it. The extension asks twice,
  the second time by typing the name. Do not suggest it as a way to "tidy up".
- **A role is listed only in the context where it was created**, but it gives its
  members their privileges in the contexts inside it too. To change a role,
  select the context where it was created.
- **The owner of a context must be one of its members.** **Change Owner...**
  offers only members; add the person with **Manage Members...** first.
- **Edit Permissions...** can lock people out. Suggest the **Access Report**
  first to see who has what.

## Useful requests

- "Who can change things in this study?": **Show Access Report...** on the
  study (choose whether to include the contexts inside it). It opens in the
  Viewer, so you can read it. **Export Access Report...** saves HTML or CSV.
- "Set up a new study like the last one": **New Context from Template...**
  creates the context and a folder layout in one step. Teams list their own
  layouts in the `SAS.clinical.contextTemplates` setting (a `name`, an optional
  `description` and `folders` such as `data/sdtm`).
- "Why can't I close this study?": check **Your privileges** for **Manage
  state**, and whether a role exists in the context.

For files, versions, signatures, the audit history and clinical jobs, see the
`sas-clinical-acceleration` skill.
