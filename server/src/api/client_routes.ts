import type { Express } from 'express';

/**
 * The shells load this deployment's web bundle. Keep the existing /api and /ws
 * contract as v1; the shell protocol is independent of the app release number.
 */
export function mountClientRoutes(app: Express, signingCertificates = process.env.ANDROID_CERT_SHA256): void {
  app.get('/api/client-info', (_req, res) => {
    res.json({ apiVersions: [1], minimumShell: { desktop: 1, android: 1 } });
  });

  // This public association grants the signed app access to this origin.
  // Never claim an app by default or trust debug certificates implicitly.
  const certificates = signingCertificates?.split(',').map(s => s.trim().toUpperCase()) ?? [];
  const configured = certificates.length > 0 && certificates.every(s => /^(?:[0-9A-F]{2}:){31}[0-9A-F]{2}$/.test(s));
  if (signingCertificates && !configured) console.warn('Android app links disabled: check ANDROID_CERT_SHA256');
  app.get('/.well-known/assetlinks.json', (_req, res) => {
    res.set('Cache-Control', 'no-cache');
    if (!configured) {
      res.status(404).json([]);
      return;
    }
    res.json([{
      relation: ['delegate_permission/common.handle_all_urls'],
      target: {
        namespace: 'android_app',
        package_name: 'org.ezchatpulse.client',
        sha256_cert_fingerprints: [...new Set(certificates)],
      },
    }]);
  });
}
