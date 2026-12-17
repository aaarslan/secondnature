export default {
  worker: {
    name: 'secondnature-site',
    compatibilityDate: '2026-12-17',
    domains: ['secondnature.dev', 'www.secondnature.dev'],
    assets: {
      htmlHandling: 'auto-trailing-slash',
      notFoundHandling: '404-page'
    },
    observability: {
      enabled: true,
      traces: {
        enabled: true
      }
    }
  }
};
