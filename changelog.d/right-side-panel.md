### Added
- A collapsible right panel for file previews and project harness files, with full-width
  display in narrow windows and project-scoped harness discovery in company mode.
- Sandboxed HTML page previews with a source toggle. Company mode disables scripts and external resources,
  and shows HTML files over 8 MiB as source.
- Local loopback HTTP site previews in a separate tab, opt-in per company login session. A browser that
  opened the app at a non-loopback address is told that such an address opens a server on its own device.
### Fixed
- Side-panel paging keys and focus restoration, and harness discovery's credential filename exclusions, Windows case handling and short root-scan cache.
