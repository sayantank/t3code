# Agent thread orchestration

Agent thread orchestration lets an agent in one thread start another T3 Code thread with a
first message. The new thread can belong to the same project or a different registered project.
It appears in the sidebar like any other thread, where you can open it, reply, stop its work, and
review its diff.

## Turn it on

1. Open **Settings** and select **Integrations**.
2. Under **Browser**, turn on **Agent thread orchestration**. It is next to the agent browser
   access setting.

The setting is off by default. Changes apply to agent sessions started after you change it. An
agent session that is already running keeps the access it had when it started.

## What the agent can choose

Every new thread starts with a message supplied by the parent agent. The agent can also choose:

- **Project**: a registered project ID or its exact absolute workspace path. The parent's project
  is the default. The project must already exist in T3 Code. This feature never adds a project.
- **Workspace**: a fresh Git worktree on a new branch, which is the default, or the project's
  workspace root. The worktree starts from the remote default branch when T3 Code can find one,
  then falls back to the checked-out branch. The agent can name another base branch.
- **Branch**: a branch name for a fresh worktree. Without one, T3 Code starts with a temporary
  `t3code` branch and renames it after the first turn. A branch named by the agent is not renamed
  automatically.
- **Provider and model**: an enabled provider instance and model chosen together. Without an
  override, T3 Code uses the target project's default model, then the parent thread's selection.
- **Permission and plan modes**: both inherit from the parent thread by default. The agent may
  request a lower permission level, but cannot raise it above the parent's level. Plan mode can be
  selected independently.
- **Title**: a starting title. Without one, T3 Code derives the title from the first message.

For spawned worktrees, project scripts marked **Run on worktree create** run just as they do for
worktrees created in the interface. The **New worktrees start from origin** setting also applies.

## What happens after the call

The parent agent receives the new thread's ID and a relative link path as soon as the first turn
has been saved and queued. It does not wait for the child agent to finish.

You can use the child thread while the parent continues its own work. On web and desktop it does
not get its own sidebar entry: it shows in the parent's **Threads** tab, and the parent's sidebar
entry gains a `↳` marker counting the threads it started. On mobile it appears in the thread list
like any other thread.

## See the thread family

The **Threads** tab in the right panel shows the thread that started the one you are reading and
every thread started from it, however deep the chain runs. Open it from the right panel's surface
launcher, by pressing `R` while that launcher is on screen, or with **Show thread family** in the
command palette.

Threads appear in the order they were started, indented under the thread that started them. Each
one names its project, its title, and its branch, with the number of a linked pull request. A
thread that is working or waiting on an approval or on your input says so where the others show
when they were last used. Select any thread to open it.

Archiving or deleting a thread does not disconnect the threads it started. It keeps its place in
the family, dimmed and marked **Archived** or **Deleted**, with everything below it still attached.
A row reads **Archived or deleted** when the environment did not say which of the two happened.

An archived thread opens read-only: you can read its history, but the composer stays closed, the
timeline offers no way to revert a checkpoint, and dropped files and terminal selections are
refused until you press **Unarchive** on the banner above it. A deleted thread is only a
placeholder, so there is nothing to open. Neither is an archived thread on an environment whose
server is too old to serve archived history, nor a row marked **Archived or deleted**.

## Approvals

T3 Code does not add a confirmation before starting the thread. Your provider's normal tool
approval rules still apply. Claude asks before the call unless the parent thread uses **Full
access**. Codex does not ask for this tool, so **Agent thread orchestration** is the only gate for
Codex sessions.

## Detecting T3 Code from a skill

Every agent process T3 Code starts has `T3CODE=1` in its environment, and commands the agent runs inherit it.
A skill that should run only inside T3 Code can check for it, for example, `test "$T3CODE" = 1`. To check whether
thread orchestration is on, look for the `start_thread` tool from the `t3-code` server instead. The variable says only that the agent runs under T3 Code.

## If a thread cannot start

A failed start leaves no thread in T3 Code. The parent agent receives a specific reason, such as
the setting being off, an unknown project, an invalid or disabled provider instance, a missing
provider or model selection, or a worktree that could not be created. Other startup failures also
include their failure detail.

If T3 Code creates the worktree directory before a later startup step fails, that directory stays
on disk even though the thread is removed.
