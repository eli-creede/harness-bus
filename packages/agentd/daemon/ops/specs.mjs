import * as specs from '../../core/specs/index.mjs';

export function specOps(ctx) {
  return {
    'specs.status': async ({ project } = {}) => ({ ...(await specs.status()), coreProjectId: project ? specs.coreProjectId(project) : null }),
  };
}
