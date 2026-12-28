# Security Policy

## Reporting Security Issues

**Please do not report security vulnerabilities through public GitHub issues.**

If you discover a security vulnerability in harness-kit, please report it through one of:

- [GitHub Security Advisories](https://github.com/harnessprotocol/harness-kit/security/advisories/new) (preferred)
- Email: security@harnesskit.ai

Include the following information:

- Description of the vulnerability
- Steps to reproduce the issue
- Potential impact
- Suggested remediation (if any)

**Expected Response Time:** We aim to acknowledge security reports within 48 hours and provide an initial assessment within 5 business days.

### Security Updates

Security updates will be released as patch versions and documented in the [GitHub Security Advisories](https://github.com/harnessprotocol/harness-kit/security/advisories) section.

## Security Model

### Architecture Overview

harness-kit is a plugin marketplace and configuration system for AI coding tools. The project consists of:

1. **Plugins** - Installable skills, agents, and scripts distributed through the marketplace
2. **Website** (`website/`) - Next.js documentation site and marketplace browser
3. **Index Service** (`packages/index-service/`) - Crawls, scans and signs the index of installable items, and serves it through a read-only HTTP API
4. **Registry Service** (`packages/registry-service/`) and **Admin Console** (`apps/admin-console/`) - Organization registry API and its web console, managed or self-hosted
5. **Desktop App** - Tauri-based desktop application with React frontend and Rust backend
6. **CLI Tools** - Command-line utilities for harness management

### Trust Boundaries

- **Plugin Code Execution**: Plugins execute with the same permissions as Claude Code. Users should review plugin code before installation.
- **Web Services**: The website, index service, registry service and admin console expose HTTP endpoints. These services should be deployed with appropriate network isolation.
- **Desktop App**: The Tauri desktop app has access to local filesystem and system APIs through its Rust backend.

### Authentication & Authorization

- **Index Service**: The HTTP API is read-only. Crawling, scanning, signing and serving each use their own database role.
- **Registry Service**: Web console users sign in with GitHub OAuth. CLI and desktop clients use a device authorization flow.
- **Plugin Permissions**: Plugins inherit the execution context of Claude Code and have access to the local filesystem within the project directory.

## Secrets Management

### Environment Variables

Sensitive configuration values should NEVER be committed to version control. Use `.env` files for local development and environment-specific secret management for production.

**For Local Development:**
1. Create a `.env` file in the relevant service directory
2. Fill in your credentials (never commit the `.env` file)
3. Ensure `.env` is in `.gitignore`

**Required Secrets by Service:**

**Index Service (`packages/index-service/`):**
- `DATABASE_URL` - Postgres connection string, one per database role
- `GITHUB_TOKEN` - crawler only
- `IMAGE_ACCESS_KEY_ID`, `IMAGE_SECRET_ACCESS_KEY` - crawler only, when listing pictures are on

See [its README](packages/index-service/README.md) for the full list per process.

**Registry Service (`packages/registry-service/`):**
- `DATABASE_URL` - Postgres connection string
- `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` - blob storage credentials
- `GITHUB_CLIENT_SECRET` - web console sign-in (used with `GITHUB_CLIENT_ID`)
- `CONTRACT_BOOTSTRAP_SECRET` - enables a test-only endpoint; leave unset in production

### Secret Rotation

- **Database Credentials**: Rotate through your database provider. Update `DATABASE_URL` in all environments.
- **API Keys**: Any third-party API keys should be rotated according to the provider's recommendations.

### Best Practices

- Use environment-specific secrets management (e.g., GitHub Secrets, Vercel Environment Variables, AWS Secrets Manager)
- Never log secrets or include them in error messages
- Use `.env.example` files to document required variables without including real values
- Limit secret access to the minimum required scope (e.g., give each index service process only its own database role)

## Deployment Security

### Production Checklist

Before deploying harness-kit services to production:

- [ ] All secrets are stored in a secure secrets management system (not in code or config files)
- [ ] `.env` files are excluded from version control (verify `.gitignore`)
- [ ] CORS is configured to allow only trusted origins
- [ ] HTTPS/TLS is enabled for all web services
- [ ] Database connection strings use SSL/TLS
- [ ] Rate limiting is configured for public API endpoints
- [ ] Logging is configured to exclude sensitive data
- [ ] Security headers are configured (CSP, HSTS, X-Frame-Options, etc.)

### Registry Service (`packages/registry-service/`)

- Terminate TLS in front of it: the service itself speaks plain HTTP and listens on all interfaces
- Set `WEB_ORIGIN` and `CLIENT_ORIGINS` to the origins you trust
- Leave `CONTRACT_BOOTSTRAP_SECRET` unset

### Desktop App (`apps/desktop/`)

- Code-sign the application for distribution
- Keep Tauri and dependencies up to date
- Follow Tauri security best practices: https://v2.tauri.app/security/
- Validate all IPC commands from the frontend
- Limit filesystem access to necessary directories

## Dependency Management

### Automated Scanning

We use automated dependency scanning to detect known vulnerabilities:

- **Node.js Dependencies**: `pnpm audit` runs in CI for all JavaScript/TypeScript packages
- **Rust Dependencies**: `cargo audit` can be used for the Tauri desktop app (`apps/desktop/src-tauri/`)
- **GitHub Dependabot**: Automatically creates PRs for dependency updates with known security issues

### Audit Thresholds

Our CI pipeline uses the following severity thresholds:

- **Critical**: Immediate action required
- **High**: Address within 7 days
- **Moderate**: Address within 30 days
- **Low**: Address in next planned update

### Dependency Updates

We follow these practices for dependency management:

1. **Regular Updates**: Review and update dependencies monthly
2. **Security Patches**: Apply security patches as soon as possible
3. **Lock Files**: Commit lock files (`pnpm-lock.yaml`, `Cargo.lock`) to ensure reproducible builds
4. **Minimal Dependencies**: Avoid unnecessary dependencies to reduce attack surface
5. **Trusted Sources**: Only use dependencies from trusted registries (npm, crates.io)

### Running Security Audits Locally

**Node.js/TypeScript Projects:**
```bash
# Run audit for all workspace packages
pnpm audit

# Run audit with specific severity threshold
pnpm audit --audit-level=moderate

# Get detailed JSON output
pnpm audit --json
```

**Rust Projects:**
```bash
# Install cargo-audit
cargo install cargo-audit

# Run audit on desktop app
cd apps/desktop/src-tauri
cargo audit
```

### Vulnerability Response

When a vulnerability is discovered:

1. **Assess Impact**: Determine if the vulnerability affects harness-kit's usage of the dependency
2. **Check for Updates**: Look for a patched version of the dependency
3. **Update or Mitigate**: Update to a safe version or implement mitigations if no update is available
4. **Test**: Verify the update doesn't break functionality
5. **Document**: Update changelog and notify users if the vulnerability could affect deployments

### Plugin Security

Since harness-kit is a plugin marketplace, special attention is given to plugin dependencies:

- Plugin authors should follow the same security practices
- Users should review plugin code and dependencies before installation
- Plugins with known vulnerabilities will be flagged in the marketplace
- Plugin updates should be tested before installation

## Supported Versions

We provide security updates for the following versions:

| Version | Supported          |
| ------- | ------------------ |
| main    | :white_check_mark: |
| 0.x.x   | :white_check_mark: |

We recommend always using the latest stable release.

## Security Tooling

In addition to dependency scanning, we recommend:

- **Static Analysis**: Use TypeScript strict mode and Rust's clippy for code quality
- **Git Hooks**: Use pre-commit hooks to prevent committing secrets (e.g., detect-secrets, git-secrets)
- **Code Review**: All changes should be reviewed before merging
- **Principle of Least Privilege**: Grant minimal necessary permissions to services and users

## Additional Resources

- [OWASP Top 10](https://owasp.org/www-project-top-ten/)
- [Tauri Security Guide](https://v2.tauri.app/security/)
- [Next.js Security Headers](https://nextjs.org/docs/advanced-features/security-headers)
- [npm Security Best Practices](https://docs.npmjs.com/security-best-practices)

---

**Last Updated:** 2026-12-27
