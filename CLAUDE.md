# Central

## This repository is public

Everything committed or pushed here, and every pull request, issue and
comment on it, is public. In all of them:

- **Other projects:** don't name any project or repository other than
  Central. Describe it as a scenario instead: "a project whose sessions run
  in a sandbox", not the project's name, its decision records, ticket ids
  or file paths.
- **Profiles and accounts:** don't name a real sandbox profile, Claude
  account or cs account. Say "the sandbox profile" or "an account", or use
  a placeholder such as `example-profile`.
- **Usernames:** don't use a real login or username in code, tests,
  fixtures or docs. Use `octocat` for GitHub and `alice` or `example` for
  anything else, and `~` or `$HOME` for home-directory paths.
- **Commit authorship is fine:** the owner's name and email as git author
  are expected. The rule is about content and messages, not authorship.

Notes that need the real names (design notes, plans, investigations about
another project) stay local: `docs/superpowers/` is excluded in
`.git/info/exclude`, so it is never committed.
