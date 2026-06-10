import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import St from 'gi://St';
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import Soup from 'gi://Soup?version=3.0';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

function decodeBytes(bytes) {
    return new TextDecoder().decode(bytes.toArray());
}

function logInfo(msg) {
    console.log(msg);
}

function logWarn(msg) {
    console.warn(msg);
}

function logError(msg, err) {
    if (err) {
        console.error(`${msg}: ${err.message || err}`);
    } else {
        console.error(msg);
    }
}

class ClockInstance {
    constructor(extension, config) {
        this.extension = extension;
        this.id = config.id;
        
        // Sync states
        this.timeOffsetSeconds = 0;
        this.hasInternetTimeOffset = false;
        this.isFetching = false;
        this.fetchError = false;
        this.retryCount = 0;
        
        // Timers and cancellables
        this.timeoutId = null;
        this.syncTimerId = null;
        this.fetchCancellable = null;
        this.fetchTimeoutId = null;

        this.indicator = new PanelMenu.Button(0.5, `Custom Time - ${this.id}`, false);
        
        this.label = new St.Label({
            text: 'Loading...',
            y_align: Clutter.ActorAlign.CENTER,
            style_class: 'panel-label'
        });
        
        // Support older PanelMenu.Button where child is added to actor
        if (this.indicator.actor) {
            this.indicator.actor.add_child(this.label);
        } else {
            this.indicator.add_child(this.label);
        }

        // Initialize popup menu items
        this.menuTimezoneItem = new PopupMenu.PopupMenuItem('', { reactive: false, can_focus: false });
        this.indicator.menu.addMenuItem(this.menuTimezoneItem);

        this.menuLocalItem = new PopupMenu.PopupMenuItem('', { reactive: false, can_focus: false });
        this.indicator.menu.addMenuItem(this.menuLocalItem);

        this.menuSyncStatusItem = new PopupMenu.PopupMenuItem('', { reactive: false, can_focus: false });
        this.indicator.menu.addMenuItem(this.menuSyncStatusItem);

        this.menuSyncNowItem = new PopupMenu.PopupMenuItem('Sync Internet Time');
        this.menuSyncNowId = this.menuSyncNowItem.connect('activate', () => {
            this.fetchInternetTimeOffset();
        });
        this.indicator.menu.addMenuItem(this.menuSyncNowItem);

        this.menuSeparatorItem = new PopupMenu.PopupSeparatorMenuItem();
        this.indicator.menu.addMenuItem(this.menuSeparatorItem);

        this.menuPreferencesItem = new PopupMenu.PopupMenuItem('Settings');
        this.menuPreferencesId = this.menuPreferencesItem.connect('activate', () => {
            this.extension._settings.set_string('selected-clock-id', this.id);
            this.extension.openPreferences();
        });
        this.indicator.menu.addMenuItem(this.menuPreferencesItem);

        // Update menu dynamically when it is opened
        this.menuOpenStateChangedId = this.indicator.menu.connect('open-state-changed', (menu, isOpen) => {
            if (isOpen) {
                this.updateMenu();
            }
        });

        // Initialize/update configurations
        this.updateConfig(config);

        Main.panel.addToStatusArea(`${this.extension.uuid}-${this.id}`, this.indicator, 0, 'right');
    }

    updateConfig(config) {
        this.name = config.name || 'Clock';
        this.timezoneStr = config.timezone || 'UTC';
        this.prefix = config['label-prefix'] || '';
        this.showLabel = config['show-label'] !== false;
        this.timeFormat = config['time-format'] || '24h';
        this.showSeconds = !!config['show-seconds'];
        
        let oldUseInternetTime = this.useInternetTime;
        this.useInternetTime = !!config['use-internet-time'];
        
        if (oldUseInternetTime !== undefined && oldUseInternetTime !== this.useInternetTime) {
            // Clear any running sync timers or fetches
            if (this.syncTimerId) {
                GLib.Source.remove(this.syncTimerId);
                this.syncTimerId = null;
            }
            this.cancelOngoingFetch();
            
            if (this.useInternetTime) {
                this.retryCount = 0;
                this.fetchInternetTimeOffset();
            } else {
                this.timeOffsetSeconds = 0;
                this.hasInternetTimeOffset = false;
                this.isFetching = false;
                this.fetchError = false;
            }
        }
        
        if (this.timeoutId) {
            GLib.Source.remove(this.timeoutId);
            this.timeoutId = null;
        }
        this.queueNextUpdate();

        if (this.menuPreferencesItem) {
            this.menuPreferencesItem.label.text = `Settings (${this.name})`;
        }
    }

    destroy() {
        this.cancelOngoingFetch();

        if (this.syncTimerId) {
            GLib.Source.remove(this.syncTimerId);
            this.syncTimerId = null;
        }

        if (this.timeoutId) {
            GLib.Source.remove(this.timeoutId);
            this.timeoutId = null;
        }

        if (this.menuSyncNowItem) {
            if (this.menuSyncNowId) {
                this.menuSyncNowItem.disconnect(this.menuSyncNowId);
                this.menuSyncNowId = null;
            }
            this.menuSyncNowItem.destroy();
            this.menuSyncNowItem = null;
        }

        if (this.menuPreferencesItem) {
            if (this.menuPreferencesId) {
                this.menuPreferencesItem.disconnect(this.menuPreferencesId);
                this.menuPreferencesId = null;
            }
            this.menuPreferencesItem.destroy();
            this.menuPreferencesItem = null;
        }

        if (this.menuTimezoneItem) {
            this.menuTimezoneItem.destroy();
            this.menuTimezoneItem = null;
        }

        if (this.menuLocalItem) {
            this.menuLocalItem.destroy();
            this.menuLocalItem = null;
        }

        if (this.menuSyncStatusItem) {
            this.menuSyncStatusItem.destroy();
            this.menuSyncStatusItem = null;
        }

        if (this.menuSeparatorItem) {
            this.menuSeparatorItem.destroy();
            this.menuSeparatorItem = null;
        }

        if (this.label) {
            this.label.destroy();
            this.label = null;
        }

        if (this.indicator) {
            if (this.menuOpenStateChangedId) {
                this.indicator.menu.disconnect(this.menuOpenStateChangedId);
                this.menuOpenStateChangedId = null;
            }
            this.indicator.destroy();
            this.indicator = null;
        }
    }

    cancelOngoingFetch() {
        if (this.fetchCancellable) {
            this.fetchCancellable.cancel();
            this.fetchCancellable = null;
        }
        if (this.fetchTimeoutId) {
            GLib.Source.remove(this.fetchTimeoutId);
            this.fetchTimeoutId = null;
        }
    }

    queueNextUpdate() {
        this.updateTime();

        if (!this.indicator) return;

        let intervalSeconds = 1;
        // If we are not displaying seconds, and we are not currently fetching time,
        // we can update once per minute on the minute boundary.
        if (!this.showSeconds && !this.isFetching && !this.indicator.menu.isOpen) {
            let now = GLib.DateTime.new_now_local();
            intervalSeconds = 60 - now.get_second();
        }

        this.timeoutId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, intervalSeconds, () => {
            this.timeoutId = null;
            this.queueNextUpdate();
            return GLib.SOURCE_REMOVE;
        });
    }

    getDisplayPrefix() {
        if (!this.showLabel) {
            return '';
        }

        if (this.prefix && this.prefix.trim().length > 0) {
            return this.prefix;
        }

        return `${this.timezoneStr}: `;
    }

    getTimezone() {
        let tzStr = this.timezoneStr || 'UTC';
        let tz = null;
        if (typeof GLib.TimeZone.new_identifier === 'function') {
            tz = GLib.TimeZone.new_identifier(tzStr);
        }
        if (!tz) {
            tz = GLib.TimeZone.new(tzStr);
        }
        if (!tz) {
            tz = GLib.TimeZone.new_utc();
        }
        return tz;
    }

    formatTime(dateTime) {
        try {
            if (this.timeFormat === 'relative-local') {
                return this.formatRelativeToLocal(dateTime);
            }

            let date = new Date(dateTime.to_unix() * 1000);
            let timeZone = this.timezoneStr === 'UTC' ? 'UTC' : this.timezoneStr;

            let options = { timeZone: timeZone };

            if (this.showSeconds) {
                options.second = '2-digit';
            }

            switch (this.timeFormat) {
                case '12h':
                    options.hour = 'numeric';
                    options.minute = '2-digit';
                    options.hour12 = true;
                    break;
                case 'human':
                    options.weekday = 'short';
                    options.day = 'numeric';
                    options.month = 'short';
                    options.year = 'numeric';
                    options.hour = 'numeric';
                    options.minute = '2-digit';
                    break;
                case '24h':
                default:
                    options.hour = 'numeric';
                    options.minute = '2-digit';
                    options.hour12 = false;
                    break;
            }

            try {
                return new Intl.DateTimeFormat('default', options).format(date);
            } catch (e) {
                // Fallback for invalid IANA timezones (e.g. custom aliases)
                let timePattern;

                if (this.showSeconds) {
                    timePattern = '%H:%M:%S';
                } else {
                    timePattern = '%H:%M';
                }

                switch (this.timeFormat) {
                    case '12h':
                        return dateTime.format(this.showSeconds ? '%-I:%M:%S %p' : '%-I:%M %p') || '';
                    case 'human':
                        return dateTime.format(this.showSeconds ? '%a, %d %b %Y %H:%M:%S' : '%a, %d %b %Y %H:%M') || '';
                    case '24h':
                    default:
                        return dateTime.format(timePattern) || '';
                }
            }
        } catch (err) {
            logError('Failed to format time', err);
            try {
                return dateTime.format('%Y-%m-%d %H:%M:%S') || 'Error';
            } catch (innerErr) {
                return 'Error';
            }
        }
    }

    formatMenuTime(dateTime, timeZoneStr) {
        try {
            let date = new Date(dateTime.to_unix() * 1000);
            let options = {
                timeZone: timeZoneStr === 'UTC' ? 'UTC' : timeZoneStr,
                weekday: 'short',
                day: 'numeric',
                month: 'short',
                year: 'numeric',
                hour: 'numeric',
                minute: '2-digit',
                second: '2-digit',
                hour12: false
            };
            return new Intl.DateTimeFormat('default', options).format(date);
        } catch (e) {
            try {
                return dateTime.format('%a, %d %b %Y %H:%M:%S') || '';
            } catch (innerErr) {
                return '';
            }
        }
    }

    formatRelativeToLocal(dateTime) {
        let localNow = GLib.DateTime.new_now_local();
        let localOffset = localNow.get_utc_offset() / 1000000;
        let targetOffset = dateTime.get_utc_offset() / 1000000;
        let offsetSeconds = targetOffset - localOffset;

        if (offsetSeconds === 0) {
            return 'same as local time';
        }

        let ahead = offsetSeconds > 0;
        let remainingSeconds = Math.abs(offsetSeconds);
        let days = Math.floor(remainingSeconds / 86400);
        remainingSeconds %= 86400;
        let hours = Math.floor(remainingSeconds / 3600);
        remainingSeconds %= 3600;
        let minutes = Math.floor(remainingSeconds / 60);

        let parts = [];
        if (days > 0) {
            parts.push(`${days} day${days === 1 ? '' : 's'}`);
        }
        if (hours > 0) {
            parts.push(`${hours} hour${hours === 1 ? '' : 's'}`);
        }
        if (minutes > 0 && parts.length < 2) {
            parts.push(`${minutes} minute${minutes === 1 ? '' : 's'}`);
        }

        if (parts.length === 0) {
            parts.push(`${Math.max(1, Math.round(Math.abs(offsetSeconds) / 60))} minute${Math.abs(offsetSeconds) >= 120 ? 's' : ''}`);
        }

        return `${parts.join(' ')} ${ahead ? 'ahead of' : 'behind'} local time`;
    }

    fetchInternetTimeOffset() {
        this.cancelOngoingFetch();

        this.isFetching = true;
        this.fetchError = false;
        this.updateTime();
        this.updateMenu();

        this.fetchCancellable = new Gio.Cancellable();
        
        let mainCancellableId = 0;
        if (this.extension._cancellable) {
            mainCancellableId = this.extension._cancellable.connect(() => {
                if (this.fetchCancellable) {
                    this.fetchCancellable.cancel();
                }
            });
        }

        let fetchMethods = [
            (cb) => this.fetchNistDaytime(cb),
            (cb) => this.fetchHttpTime('https://clients3.google.com/generate_204', 'date-header', cb),
            (cb) => this.fetchHttpTime('https://cloudflare.com/cdn-cgi/trace', 'cloudflare-trace', cb),
            (cb) => this.fetchHttpTime('https://www.baidu.com', 'date-header', cb)
        ];

        let attemptIndex = 0;

        let tryNext = () => {
            if (this.extension._cancellable && this.extension._cancellable.is_cancelled()) {
                cleanup();
                return;
            }

            if (attemptIndex >= fetchMethods.length) {
                cleanup();
                this.handleFetchFailure();
                return;
            }

            let currentMethod = fetchMethods[attemptIndex];
            attemptIndex++;

            this.fetchTimeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 10000, () => {
                this.fetchTimeoutId = null;
                logWarn(`Time sync attempt ${attemptIndex} timed out for clock: ${this.name}.`);
                tryNext();
                return GLib.SOURCE_REMOVE;
            });

            currentMethod((success, offset) => {
                if (this.fetchTimeoutId) {
                    GLib.Source.remove(this.fetchTimeoutId);
                    this.fetchTimeoutId = null;
                }

                if (success) {
                    cleanup();
                    this.handleFetchSuccess(offset);
                } else {
                    tryNext();
                }
            });
        };

        let cleanup = () => {
            if (mainCancellableId && this.extension._cancellable) {
                this.extension._cancellable.disconnect(mainCancellableId);
                mainCancellableId = 0;
            }
            this.fetchCancellable = null;
        };

        tryNext();
    }

    fetchNistDaytime(callback) {
        if (!this.fetchCancellable) {
            callback(false);
            return;
        }

        let client = new Gio.SocketClient();
        client.set_timeout(8);
        client.connect_to_host_async('time.nist.gov', 13, this.fetchCancellable, (socketClient, res) => {
            try {
                let connection = socketClient.connect_to_host_finish(res);
                let inputStream = connection.get_input_stream();

                inputStream.read_bytes_async(1024, GLib.PRIORITY_DEFAULT, this.fetchCancellable, (stream, bytesRes) => {
                    try {
                        let bytes = stream.read_bytes_finish(bytesRes);
                        let text = decodeBytes(bytes).trim();
                        if (!text) {
                            throw new Error('Empty response from NIST');
                        }

                        let parsed = this.parseNistDaytimeResponse(text);
                        let sysUnix = GLib.DateTime.new_now_utc().to_unix();
                        let offset = parsed.to_unix() - sysUnix;
                        callback(true, offset);
                    } catch (e) {
                        if (e.matches && e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED)) {
                            return;
                        }
                        logWarn(`NIST read failed: ${e.message || e}`);
                        callback(false);
                    }
                });
            } catch (e) {
                if (e.matches && e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED)) {
                    return;
                }
                logWarn(`NIST connection failed: ${e.message || e}`);
                callback(false);
            }
        });
    }

    fetchHttpTime(url, type, callback) {
        if (!this.fetchCancellable || !this.extension._soupSession) {
            callback(false);
            return;
        }

        let message = Soup.Message.new('GET', url);
        
        this.extension._soupSession.send_and_read_async(message, GLib.PRIORITY_DEFAULT, this.fetchCancellable, (session, res) => {
            try {
                let bytes = session.send_and_read_finish(res);
                if (message.get_status() !== 200 && message.get_status() !== 204) {
                    throw new Error(`HTTP status ${message.get_status()}`);
                }

                let offset = 0;
                let sysUnix = GLib.DateTime.new_now_utc().to_unix();

                if (type === 'date-header') {
                    let headers = message.get_response_headers();
                    let dateStr = headers ? headers.get_one('Date') : null;
                    if (!dateStr) {
                        throw new Error('Date header not found');
                    }
                    let parsedMs = Date.parse(dateStr);
                    if (isNaN(parsedMs)) {
                        throw new Error(`Invalid Date header format: ${dateStr}`);
                    }
                    offset = Math.round(parsedMs / 1000) - sysUnix;
                } else if (type === 'cloudflare-trace') {
                    let text = decodeBytes(bytes);
                    let match = text.match(/ts=(\d+(?:\.\d+)?)/);
                    if (!match) {
                        throw new Error('No timestamp in Cloudflare trace response');
                    }
                    let parsedUnix = Math.round(parseFloat(match[1]));
                    offset = parsedUnix - sysUnix;
                } else {
                    throw new Error('Unknown HTTP time format');
                }

                callback(true, offset);
            } catch (e) {
                if (e.matches && e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED)) {
                    return;
                }
                logWarn(`HTTP sync from ${url} failed: ${e.message || e}`);
                callback(false);
            }
        });
    }

    parseNistDaytimeResponse(line) {
        let match = line.match(/^(\d{5})\s+(\d{2})-(\d{2})-(\d{2})\s+(\d{2}):(\d{2}):(\d{2})/);
        if (!match) {
            throw new Error(`Unexpected NIST response format: ${line}`);
        }

        let year = Number.parseInt(match[2], 10);
        year = year >= 70 ? 1900 + year : 2000 + year;

        let month = Number.parseInt(match[3], 10);
        let day = Number.parseInt(match[4], 10);
        let hour = Number.parseInt(match[5], 10);
        let minute = Number.parseInt(match[6], 10);
        let second = Number.parseInt(match[7], 10);

        let utcZone = GLib.TimeZone.new_utc();
        let dateTime = GLib.DateTime.new(utcZone, year, month, day, hour, minute, second);
        if (!dateTime) {
            throw new Error(`Failed to create UTC time from NIST response: ${line}`);
        }

        return dateTime;
    }

    handleFetchSuccess(offset) {
        this.timeOffsetSeconds = offset;
        this.hasInternetTimeOffset = true;
        this.isFetching = false;
        this.fetchError = false;
        this.retryCount = 0;
        
        this.updateTime();
        this.updateMenu();

        logInfo(`Time sync successful for clock: ${this.name}. Offset: ${offset}s. Next sync scheduled in 1 hour.`);

        if (this.syncTimerId) {
            GLib.Source.remove(this.syncTimerId);
        }

        this.syncTimerId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 3600, () => {
            this.syncTimerId = null;
            if (this.useInternetTime) {
                this.fetchInternetTimeOffset();
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    handleFetchFailure() {
        this.isFetching = false;
        this.fetchError = true;
        
        this.updateTime();
        this.updateMenu();

        this.retryCount = (this.retryCount || 0) + 1;
        let delaySeconds = Math.min(30 * Math.pow(2, this.retryCount - 1), 600);

        logWarn(`Time sync failed for clock: ${this.name}. Retrying in ${delaySeconds}s (attempt ${this.retryCount})...`);

        if (this.syncTimerId) {
            GLib.Source.remove(this.syncTimerId);
        }

        this.syncTimerId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, delaySeconds, () => {
            this.syncTimerId = null;
            if (this.useInternetTime) {
                this.fetchInternetTimeOffset();
            }
            return GLib.SOURCE_REMOVE;
        });
    }
    
    updateTime() {
        if (!this.label) return;

        try {
            let tz = this.getTimezone();
            let dt;
            if (this.useInternetTime && this.hasInternetTimeOffset) {
                let sysUtc = GLib.DateTime.new_now_utc();
                let adjustedUtc = sysUtc.add_seconds(this.timeOffsetSeconds);
                dt = adjustedUtc.to_timezone(tz);
            } else {
                dt = GLib.DateTime.new_now(tz);
            }
            
            if (!dt) {
                throw new Error('Failed to retrieve date time');
            }

            let timeStr = this.formatTime(dt);
            this.label.text = `${this.getDisplayPrefix()}${timeStr}`;
        } catch (e) {
            logError('Error updating clock time label', e);
            try {
                let dt = GLib.DateTime.new_now_local();
                let timeStr = this.formatTime(dt);
                this.label.text = `${this.getDisplayPrefix()}${timeStr}`;
            } catch (fallbackErr) {
                this.label.text = this.timezoneStr || 'Clock';
            }
        }

        this.updateMenu();
    }

    updateMenu() {
        if (!this.indicator || !this.indicator.menu || !this.indicator.menu.isOpen) {
            return;
        }

        try {
            let tz = this.getTimezone();
            let dtTarget;
            let dtLocal = GLib.DateTime.new_now_local();

            if (this.useInternetTime && this.hasInternetTimeOffset) {
                let sysUtc = GLib.DateTime.new_now_utc();
                dtTarget = sysUtc.add_seconds(this.timeOffsetSeconds).to_timezone(tz);
                dtLocal = sysUtc.add_seconds(this.timeOffsetSeconds).to_local();
            } else {
                dtTarget = GLib.DateTime.new_now(tz);
            }

            let prefix = this.getDisplayPrefix().trim();
            if (prefix.endsWith(':')) {
                prefix = prefix.slice(0, -1);
            }
            if (!prefix) {
                prefix = this.timezoneStr;
            }

            let targetTimeStr = this.formatMenuTime(dtTarget, this.timezoneStr);
            this.menuTimezoneItem.label.text = `${prefix}: ${targetTimeStr}`;

            let localTimeStr = this.formatMenuTime(dtLocal, 'local');
            this.menuLocalItem.label.text = `Local Time: ${localTimeStr}`;

            let syncStatus = '';
            if (!this.useInternetTime) {
                syncStatus = 'Internet Sync: Disabled';
            } else if (this.isFetching) {
                syncStatus = 'Internet Sync: Syncing...';
            } else if (this.fetchError) {
                syncStatus = 'Internet Sync: Failed (Using System Time)';
            } else if (this.hasInternetTimeOffset) {
                let off = this.timeOffsetSeconds;
                let offStr = off >= 0 ? `+${off.toFixed(2)}s` : `${off.toFixed(2)}s`;
                syncStatus = `Internet Sync: Synced (Offset: ${offStr})`;
            } else {
                syncStatus = 'Internet Sync: Pending...';
            }
            this.menuSyncStatusItem.label.text = syncStatus;

            this.menuSyncNowItem.sensitive = this.useInternetTime && !this.isFetching;
        } catch (e) {
            logError('Error updating popup menu items', e);
        }
    }
}

export default class CustomTimeExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._cancellable = new Gio.Cancellable();
        this._soupSession = new Soup.Session();
        
        this._clocks = new Map();
        
        // Listen to settings changes
        this._settingsChangedId = this._settings.connect('changed', (settings, key) => {
            if (key === 'clocks-json') {
                this._syncClocksFromSettings();
            }
        });

        // Network change monitoring
        this._networkMonitorId = Gio.NetworkMonitor.get_default().connect('network-changed', (monitor, available) => {
            if (available) {
                for (let clock of this._clocks.values()) {
                    if (clock.useInternetTime && (clock.fetchError || !clock.hasInternetTimeOffset) && !clock.isFetching) {
                        logInfo(`Network connected. Retrying time sync for clock: ${clock.name}...`);
                        clock.retryCount = 0;
                        if (clock.syncTimerId) {
                            GLib.Source.remove(clock.syncTimerId);
                            clock.syncTimerId = null;
                        }
                        clock.fetchInternetTimeOffset();
                    }
                }
            }
        });

        this._syncClocksFromSettings();
    }

    disable() {
        if (this._settingsChangedId) {
            this._settings.disconnect(this._settingsChangedId);
            this._settingsChangedId = null;
        }

        if (this._networkMonitorId) {
            Gio.NetworkMonitor.get_default().disconnect(this._networkMonitorId);
            this._networkMonitorId = null;
        }

        if (this._cancellable) {
            this._cancellable.cancel();
            this._cancellable = null;
        }

        for (let clock of this._clocks.values()) {
            clock.destroy();
        }
        this._clocks.clear();
        this._clocks = null;

        this._settings = null;
        if (this._soupSession) {
            this._soupSession.abort();
            this._soupSession = null;
        }
    }

    _getClocks() {
        let jsonStr = this._settings.get_string('clocks-json');
        let clocks = [];
        try {
            if (jsonStr && jsonStr.trim() !== '' && jsonStr.trim() !== '[]') {
                clocks = JSON.parse(jsonStr);
            }
        } catch (e) {
            logError('Error parsing clocks-json', e);
        }

        // Migration logic: if clocks-json is empty/uninitialized, migrate from individual settings
        if (!jsonStr || jsonStr.trim() === '') {
            clocks = [{
                id: 'default',
                name: 'Primary Clock',
                timezone: this._settings.get_string('timezone') || 'UTC',
                'label-prefix': this._settings.get_string('label-prefix') || '',
                'show-label': this._settings.get_boolean('show-label'),
                'time-format': this._settings.get_string('time-format') || '24h',
                'show-seconds': this._settings.get_boolean('show-seconds'),
                'use-internet-time': this._settings.get_boolean('use-internet-time')
            }];
            this._settings.set_string('clocks-json', JSON.stringify(clocks));
        }

        return clocks;
    }

    _syncClocksFromSettings() {
        let configs = this._getClocks();
        let configIds = new Set(configs.map(c => c.id));

        // 1. Destroy clocks no longer present
        for (let [id, clock] of this._clocks.entries()) {
            if (!configIds.has(id)) {
                clock.destroy();
                this._clocks.delete(id);
            }
        }

        // 2. Add or update remaining clocks
        for (let config of configs) {
            if (this._clocks.has(config.id)) {
                let clock = this._clocks.get(config.id);
                clock.updateConfig(config);
            } else {
                let clock = new ClockInstance(this, config);
                this._clocks.set(config.id, clock);
            }
        }
    }
}
