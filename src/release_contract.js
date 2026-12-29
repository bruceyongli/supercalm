// A deploy-source declaration is atomic: directory-only permits a stale branch, while branch-only
// cannot prove where the release command ran. Keep this pure so configuration validation is easy to
// test without booting the HTTP server that owns release-monitor routes.
export function assertCompleteReleaseSource(sourceDir, sourceBranch) {
  if (!!sourceDir !== !!sourceBranch) throw new Error('source_dir and source_branch must be configured together');
  return Boolean(sourceDir && sourceBranch);
}

// The controller has a deployable main checkout. A dedicated executor runs a
// detached copy of the service and owns separate project checkouts. On a Mac
// that hosts both, retain the interlock protecting the controller checkout.
export function requiresControllerGuard({ session, project, node, selfDeploy, controllerPresent }) {
  const workerProject = node && node !== 'local' && selfDeploy === false && controllerPresent === false
    && session?.execution_node === node && session.execution_checkout && !session.execution_dormant
    && !session.execution_history_only && project?.id && project.id === session.project_id
    && project.lifecycle !== 'temporary' && project.path;
  return !workerProject;
}

// Used by the live endpoint and by already-running command wrappers. A missing
// package automation entry cannot decide whether a repository's own workflow
// is ready or whether the operator authorized a release.
export function releaseWorkflow(context) {
  if (context?.self_deploy) return {
    route: 'self_integration',
    controller: true, blocker: context.release_blocker || null,
    ...(context.session_id && { check: '/api/session/' + context.session_id + '/integration-check',
      submit: '/api/session/' + context.session_id + '/integrate', status: '/api/session/' + context.session_id + '/integration-status' }),
    guidance: context.release_blocker
      ? 'Controller integration unavailable (' + context.release_blocker + '). Respect the configured permissions and fix the actual prerequisite.'
      : 'Unless the operator requested no deployment, a SuperCalm fix or update includes gated release and verification. No per-commit confirmation. POST /integrate from this session. The controller imports the clean HEAD, runs the checks on local SSD and uses the canonical bin/deploy workflow. Read /integration-status until GREEN. Diagnose and fix routine failures without asking for a new release grant. Preserve safety holds.',
  };
  if (context?.auto_release) {
    if (!context.source_dir || !context.source_branch || !context.project_path || !context.release_scripts?.length) {
      return { route: 'incomplete', guidance: 'The project release source contract is incomplete. Check the approved source, branch and script.' };
    }
    return {
      route: 'reviewed_package',
      guidance: 'Use release_runner from the declared package directory. Check with --check npm run SCRIPT first. A successful check does not publish.',
    };
  }
  if (context?.source_dir || context?.source_branch || context?.release_scripts?.length) return {
    route: 'manual',
    guidance: 'Automatic project release is not configured or was disabled. Respect the declared source and branch. This session cannot run an automated package release without a live grant.',
  };
  return {
    route: 'repository',
    guidance: 'AIOS package automation is not configured. Check the project’s own reviewed workflow and operator authorization. The isolation flag alone does not establish a release blocker or grant permission. Report the exact missing prerequisite or refused command.',
  };
}
