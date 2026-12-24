"""Harden the pinned Google Device Access plugin.

The upstream release asks Google for devices once, at launch, and closes event
delivery for good after a single rejected request. A hub that starts before the
router does would therefore stay unresponsive until someone restarted it. These
edits keep retrying, bring the cached state up to date after an outage, and
remove a diagnostic that included the entire OAuth configuration.
"""
import hashlib

PLATFORM_SHA256 = "fb9978a5426c6ae6af0c61f7a36c052b9f7db157bb29ce3ea55a9de4f3c6a397"
API_SHA256 = "ea7f391a4e22793341a9614acb5c6b858bf65c6d31752751b8fed3bafd6fa67a"
README = b"https://github.com/potmat/homebridge-google-nest-sdm#where-do-the-config-values-come-from"

PLATFORM_EDITS = [
    (b'log.error(`${platformConfig.platform} is not configured correctly. The configuration provided was: ${JSON.stringify(this.config)}`);',
     b"log.error('Device Access configuration is incomplete. Check the project settings in Starnest.');"),
    (b"""        const devices = await this.smartDeviceManagement.list_devices();
        if (!devices)
            return;
""",
     b"""        const devices = await this.smartDeviceManagement.list_devices();
        if (!devices) {
            // Google was unreachable or refused the request. Cached accessories have
            // no handlers until discovery succeeds, so keep trying.
            this.discoveryDelay = Math.min((this.discoveryDelay || 7500) * 2, 300000);
            setTimeout(() => void this.discoverDevices(), this.discoveryDelay);
            return;
        }
        this.log.info(`Connected to Google Device Access (${devices.length} devices).`);
"""),
]

API_EDITS = [
    (b"""            this.subscription.on('error', error => {
                this.log.error("Plugin initialization failed, there was a failure with event subscription. Did you read the readme: """ + README + b"""", error);
                this.subscribed = false;
            });
""",
     b"""            this.subscription.on('error', error => {
                this.log.error(`Google event delivery stopped: ${(0, ApiError_1.describeApiError)(error)}`);
                void this.resumeEvents();
            });
"""),
    (b"""there was a failure with event subscription. Did you read the readme: """ + README + b"""", error);""",
     b"""there was a failure with event subscription.", (0, ApiError_1.describeApiError)(error));"""),
    (b"""    async list_devices() {
""",
     b"""    // The Pub/Sub client closes the subscription after an error it considers
    // permanent. That includes a brief failure to refresh the access token.
    async resumeEvents() {
        if (this.resuming)
            return;
        this.resuming = true;
        // Back off across repeated failures, and start over after a stable period.
        if (Date.now() - (this.resumedAt || 0) > 600000)
            this.resumeDelay = 7500;
        for (;;) {
            this.resumeDelay = Math.min(this.resumeDelay * 2, 300000);
            await new Promise(resolve => setTimeout(resolve, this.resumeDelay));
            try {
                const response = await this.smartdevicemanagement.enterprises.devices.list({ parent: `enterprises/${this.projectId}` });
                // Changes made during the outage were never delivered as events.
                for (const latest of response.data.devices || []) {
                    const device = (this.devices || []).find(known => known.getName() === latest.name);
                    if (device) {
                        device.device = latest;
                        device.lastRefresh = Date.now();
                    }
                }
                this.resuming = false;
                this.resumedAt = Date.now();
                this.subscription.open();
                this.log.info('Reconnected to Google Device Access.');
                return;
            }
            catch (error) {
                this.log.error(`Could not reconnect to Google: ${(0, ApiError_1.describeApiError)(error)}`);
            }
        }
    }
    async list_devices() {
"""),
]


def edit(source, digest, edits):
    """Apply every edit to the exact reviewed source, or refuse to change it."""
    if hashlib.sha256(source).hexdigest() != digest:
        raise ValueError("Unexpected Google Device Access plugin source")
    for before, after in edits:
        if source.count(before) != 1:
            raise ValueError("Unexpected Google Device Access plugin source")
        source = source.replace(before, after)
    return source


def platform(source):
    return edit(source, PLATFORM_SHA256, PLATFORM_EDITS)


def api(source):
    return edit(source, API_SHA256, API_EDITS)
