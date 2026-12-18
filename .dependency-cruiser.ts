export default {
  forbidden: [
    { name: 'no-circular', severity: 'error', from: {}, to: { circular: true } },
    { name: 'no-unresolved', severity: 'error', from: {}, to: { couldNotResolve: true } },
    {
      name: 'frontend-backend-boundary',
      severity: 'error',
      from: { path: '^src/frontend/' },
      to: { path: '^src/backend/' },
    },
    {
      name: 'backend-frontend-boundary',
      severity: 'error',
      from: { path: '^src/backend/' },
      to: { path: '^src/frontend/' },
    },
    {
      name: 'services-must-not-import-routes',
      severity: 'error',
      from: { path: '^src/backend/services/' },
      to: { path: '^src/backend/routes/' },
    },
  ],
  options: { doNotFollow: { path: 'node_modules' }, tsConfig: { fileName: 'tsconfig.json' } },
};
