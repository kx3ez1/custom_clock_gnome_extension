import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';
import GObject from 'gi://GObject';
import GLib from 'gi://GLib';
import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

const TimezoneItem = GObject.registerClass({
    Properties: {
        'name': GObject.ParamSpec.string('name', 'Name', 'Timezone name', GObject.ParamFlags.READWRITE, ''),
        'search-key': GObject.ParamSpec.string('search-key', 'SearchKey', 'Keys to match in search', GObject.ParamFlags.READWRITE, ''),
    }
}, class TimezoneItem extends GObject.Object {
    _init(name, searchKey) {
        super._init({ name, 'search-key': searchKey });
    }
});

function getSpellingVariations(word) {
    let variations = new Set();
    variations.add(word);
    
    // Rule: Double letters -> single letters
    let simplified = word.replace(/(.)\1/g, '$1');
    variations.add(simplified);
    
    // Rule: t <-> th
    if (word.includes('th')) {
        variations.add(word.replace(/th/g, 't'));
    } else if (word.includes('t')) {
        variations.add(word.replace(/t/g, 'th'));
    }
    
    // Rule: c <-> k
    if (word.includes('c')) {
        variations.add(word.replace(/c/g, 'k'));
    }
    if (word.includes('k')) {
        variations.add(word.replace(/k/g, 'c'));
    }
    
    // Rule: y <-> i
    if (word.includes('y')) {
        variations.add(word.replace(/y/g, 'i'));
    }
    if (word.includes('i')) {
        variations.add(word.replace(/i/g, 'y'));
    }
    
    // Rule: f <-> ph
    if (word.includes('f')) {
        variations.add(word.replace(/f/g, 'ph'));
    }
    if (word.includes('ph')) {
        variations.add(word.replace(/ph/g, 'f'));
    }
    
    // Rule: s <-> z
    if (word.includes('s')) {
        variations.add(word.replace(/s/g, 'z'));
    }
    if (word.includes('z')) {
        variations.add(word.replace(/z/g, 's'));
    }
    
    return Array.from(variations);
}

function generateSearchKey(tz) {
    let tzLower = tz.toLowerCase();
    let keys = new Set();
    
    // Add original full name and variations of slashes/underscores
    keys.add(tzLower);
    keys.add(tzLower.replace(/[\/_]/g, ' '));
    keys.add(tzLower.replace(/[\/_]/g, ''));
    
    // Extract all individual parts/words (split by slash or underscore)
    let parts = tzLower.split(/[\/_]/);
    
    // Add initials
    if (parts.length > 1) {
        let initials = parts.map(p => p[0]).join('');
        keys.add(initials);
        
        let cityParts = parts.slice(1);
        let cityInitials = cityParts.map(p => p[0]).join('');
        keys.add(cityInitials);
    }
    
    // Generate spelling variations for each word part
    parts.forEach(part => {
        if (part.length < 2) return;
        
        // Add spelling variations for this part
        getSpellingVariations(part).forEach(variation => {
            keys.add(variation);
        });
    });
    
    // Put city name (last part) first to optimize prefix matching on older systems
    let orderedKeys = [];
    if (parts.length > 0) {
        let city = parts[parts.length - 1];
        getSpellingVariations(city).forEach(variation => {
            orderedKeys.push(variation);
        });
    }
    
    // Append the rest of the generated keys
    keys.forEach(k => {
        if (!orderedKeys.includes(k)) {
            orderedKeys.push(k);
        }
    });
    
    return orderedKeys.join(' ');
}

function _loadClocks(settings) {
    let jsonStr = settings.get_string('clocks-json');
    let clocks = [];
    
    // If jsonStr is empty/uninitialized, try migrating from old individual settings
    if (!jsonStr || jsonStr.trim() === '') {
        clocks = [{
            id: 'default',
            name: 'Primary Clock',
            timezone: settings.get_string('timezone') || 'UTC',
            'label-prefix': settings.get_string('label-prefix') || '',
            'show-label': settings.get_boolean('show-label'),
            'time-format': settings.get_string('time-format') || '24h',
            'show-seconds': settings.get_boolean('show-seconds'),
            'use-internet-time': settings.get_boolean('use-internet-time')
        }];
        settings.set_string('clocks-json', JSON.stringify(clocks));
        return clocks;
    }

    try {
        clocks = JSON.parse(jsonStr);
    } catch (e) {
        console.error('Error parsing clocks-json in prefs:', e);
    }
    return clocks;
}

function _saveClocks(settings, clocks) {
    settings.set_string('clocks-json', JSON.stringify(clocks));
}

function _getUniqueClockName(clocks, targetClockId, desiredName) {
    let name = desiredName.trim();
    if (!name) {
        name = 'Clock';
    }
    
    let isDuplicate = (candidateName) => {
        return clocks.some(c => c.id !== targetClockId && c.name.toLowerCase() === candidateName.toLowerCase());
    };
    
    if (!isDuplicate(name)) {
        return name;
    }
    
    let match = name.match(/^(.*?)\s*(\d+)$/);
    let baseName = name;
    let counter = 2;
    if (match) {
        baseName = match[1].trim();
        counter = parseInt(match[2], 10) + 1;
    }
    
    let candidate = `${baseName} ${counter}`;
    while (isDuplicate(candidate)) {
        counter++;
        candidate = `${baseName} ${counter}`;
    }
    return candidate;
}

function _collectZoneinfoTimezones(directory, prefix, timezones) {
    let metadataFiles = new Set([
        'zone.tab',
        'zone1970.tab',
        'zonenow.tab',
        'leapseconds',
        'leap-seconds.list',
        'tzdata.zi',
        'posixrules',
        'localtime',
        'iso3166.tab',
    ]);

    try {
        let enumerator = directory.enumerate_children('standard::name,standard::type', Gio.FileQueryInfoFlags.NONE, null);
        let info;

        while ((info = enumerator.next_file(null)) !== null) {
            let name = info.get_name();
            if (!name || metadataFiles.has(name)) {
                continue;
            }

            if (prefix === '' && (name === 'posix' || name === 'right' || name === 'SystemV')) {
                continue;
            }

            let child = directory.get_child(name);
            let relativeName = prefix ? `${prefix}/${name}` : name;

            if (info.get_file_type() === Gio.FileType.DIRECTORY) {
                _collectZoneinfoTimezones(child, relativeName, timezones);
                continue;
            }

            if (relativeName) {
                timezones.add(relativeName);
            }
        }

        enumerator.close(null);
    } catch (e) {
        console.warn(`Error scanning zoneinfo directory ${directory.get_path()}:`, e);
    }
}

function _loadSystemTimezones() {
    let timezones = new Set(['UTC']);

    let root = Gio.File.new_for_path('/usr/share/zoneinfo');
    _collectZoneinfoTimezones(root, '', timezones);

    if (timezones.size <= 2) {
        let fallbacks = [
            'Africa/Cairo', 'Africa/Casablanca', 'Africa/Johannesburg', 'Africa/Lagos', 'Africa/Nairobi',
            'America/Anchorage', 'America/Argentina/Buenos_Aires', 'America/Bogota', 'America/Caracas',
            'America/Chicago', 'America/Denver', 'America/Halifax', 'America/Los_Angeles', 'America/Mexico_City',
            'America/New_York', 'America/Phoenix', 'America/Santiago', 'America/Sao_Paulo', 'America/St_Johns',
            'Asia/Baghdad', 'Asia/Bangkok', 'Asia/Calcutta', 'Asia/Dubai', 'Asia/Hong_Kong', 'Asia/Jakarta',
            'Asia/Jerusalem', 'Asia/Kabul', 'Asia/Karachi', 'Asia/Kathmandu', 'Asia/Kolkata', 'Asia/Manila',
            'Asia/Riyadh', 'Asia/Seoul', 'Asia/Shanghai', 'Asia/Singapore', 'Asia/Taipei', 'Asia/Tehran', 'Asia/Tokyo',
            'Atlantic/Azores', 'Atlantic/Canary', 'Atlantic/Reykjavik',
            'Australia/Adelaide', 'Australia/Brisbane', 'Australia/Darwin', 'Australia/Melbourne', 'Australia/Perth', 'Australia/Sydney',
            'Europe/Amsterdam', 'Europe/Athens', 'Europe/Belgrade', 'Europe/Berlin', 'Europe/Brussels', 'Europe/Budapest',
            'Europe/Copenhagen', 'Europe/Dublin', 'Europe/Helsinki', 'Europe/Istanbul', 'Europe/Kiev', 'Europe/Lisbon',
            'Europe/London', 'Europe/Madrid', 'Europe/Moscow', 'Europe/Paris', 'Europe/Prague', 'Europe/Rome',
            'Europe/Stockholm', 'Europe/Vienna', 'Europe/Warsaw', 'Europe/Zurich',
            'Pacific/Auckland', 'Pacific/Chatham', 'Pacific/Fiji', 'Pacific/Honolulu', 'Pacific/Kiritimati'
        ];
        fallbacks.forEach(tz => timezones.add(tz));
    }

    return [...timezones].sort((left, right) => {
        if (left === 'UTC') {
            return -1;
        }
        if (right === 'UTC') {
            return 1;
        }
        return left.localeCompare(right);
    });
}

export default class CustomTimePreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        let settings = this.getSettings();
        
        let timezones = _loadSystemTimezones();
        let clocks = _loadClocks(settings);
        
        clocks.forEach(clock => {
            if (clock.timezone && !timezones.includes(clock.timezone)) {
                timezones.push(clock.timezone);
            }
        });
        
        timezones.sort((left, right) => {
            if (left === 'UTC') return -1;
            if (right === 'UTC') return 1;
            return left.localeCompare(right);
        });

        let tzModel = Gio.ListStore.new(TimezoneItem);
        timezones.forEach(tz => {
            tzModel.append(new TimezoneItem(tz, generateSearchKey(tz)));
        });

        let tzRowFactory = Gtk.SignalListItemFactory.new();
        tzRowFactory.connect('setup', (fact, listItem) => {
            let label = Gtk.Label.new('');
            label.xalign = 1;
            listItem.set_child(label);
        });
        tzRowFactory.connect('bind', (fact, listItem) => {
            let label = listItem.get_child();
            let item = listItem.get_item();
            label.set_text(item.name);
        });

        let tzListFactory = Gtk.SignalListItemFactory.new();
        tzListFactory.connect('setup', (fact, listItem) => {
            let label = Gtk.Label.new('');
            label.xalign = 0;
            label.margin_start = 12;
            label.margin_end = 12;
            label.margin_top = 8;
            label.margin_bottom = 8;
            listItem.set_child(label);
        });
        tzListFactory.connect('bind', (fact, listItem) => {
            let label = listItem.get_child();
            let item = listItem.get_item();
            label.set_text(item.name);
        });

        let timeFormatOptions = [
            { id: '24h', label: '24-hour (13:45:08)' },
            { id: '12h', label: '12-hour (1:45:08 PM)' },
            { id: 'human', label: 'Human-readable (Wed, 09 Jun 2026 13:45)' },
            { id: 'relative-local', label: 'Relative to local time (10 hours ahead)' },
        ];

        let formatModel = new Gtk.StringList();
        timeFormatOptions.forEach(option => formatModel.append(option.label));

        let formatRowFactory = Gtk.SignalListItemFactory.new();
        formatRowFactory.connect('setup', (fact, listItem) => {
            let label = Gtk.Label.new('');
            label.xalign = 1;
            listItem.set_child(label);
        });
        formatRowFactory.connect('bind', (fact, listItem) => {
            let label = listItem.get_child();
            let item = listItem.get_item();
            label.set_text(item.string);
        });

        let formatListFactory = Gtk.SignalListItemFactory.new();
        formatListFactory.connect('setup', (fact, listItem) => {
            let label = Gtk.Label.new('');
            label.xalign = 0;
            label.margin_start = 12;
            label.margin_end = 12;
            label.margin_top = 8;
            label.margin_bottom = 8;
            listItem.set_child(label);
        });
        formatListFactory.connect('bind', (fact, listItem) => {
            let label = listItem.get_child();
            let item = listItem.get_item();
            label.set_text(item.string);
        });

        let page = new Adw.PreferencesPage({
            title: 'Clocks',
            icon_name: 'preferences-system-time-symbolic'
        });
        window.add(page);
        
        let actionsGroup = new Adw.PreferencesGroup({
            title: 'Manage Clocks',
            description: 'Add or remove secondary clocks'
        });
        page.add(actionsGroup);
        
        let addRow = new Adw.ActionRow({
            title: 'Add New Clock',
            subtitle: 'Create a new custom clock instance',
            activatable: true
        });
        let addIcon = new Gtk.Image({ icon_name: 'list-add-symbolic' });
        addRow.add_suffix(addIcon);
        actionsGroup.add(addRow);

        let clocksGroup = null;

        let rebuildUI = () => {
            if (clocksGroup) {
                page.remove(clocksGroup);
            }

            clocksGroup = new Adw.PreferencesGroup({
                title: 'Clock Instances',
                description: 'Configure details for each clock instance'
            });
            page.add(clocksGroup);

            let currentClocks = _loadClocks(settings);
            let selectedId = settings.get_string('selected-clock-id');

            currentClocks.forEach(clock => {
                let expanderRow = new Adw.ExpanderRow({
                    title: clock.name || 'Clock',
                    subtitle: clock.timezone || 'UTC'
                });
                clocksGroup.add(expanderRow);

                if (selectedId && clock.id === selectedId) {
                    expanderRow.expanded = true;
                    settings.set_string('selected-clock-id', '');
                }

                let deleteBtn = new Gtk.Button({
                    icon_name: 'user-trash-symbolic',
                    valign: Gtk.Align.CENTER,
                    has_frame: false,
                    tooltip_text: 'Delete this clock'
                });
                deleteBtn.add_css_class('destructive-action');
                deleteBtn.connect('clicked', () => {
                    let updatedClocks = _loadClocks(settings).filter(c => c.id !== clock.id);
                    _saveClocks(settings, updatedClocks);
                    rebuildUI();
                });
                expanderRow.add_action(deleteBtn);

                let nameRow = new Adw.EntryRow({
                    title: 'Unique Name',
                    text: clock.name || ''
                });
                
                nameRow.connect('notify::text', () => {
                    expanderRow.title = nameRow.text || 'Unnamed Clock';
                });

                let checkAndSaveName = () => {
                    let text = nameRow.text.trim();
                    let latestClocks = _loadClocks(settings);
                    let uniqueName = _getUniqueClockName(latestClocks, clock.id, text);
                    
                    if (nameRow.text !== uniqueName) {
                        nameRow.text = uniqueName;
                    }
                    expanderRow.title = uniqueName;
                    
                    let target = latestClocks.find(c => c.id === clock.id);
                    if (target) {
                        target.name = uniqueName;
                        _saveClocks(settings, latestClocks);
                    }
                };

                nameRow.connect('entry-activated', () => {
                    checkAndSaveName();
                });

                let focusController = new Gtk.EventControllerFocus();
                focusController.connect('leave', () => {
                    checkAndSaveName();
                });
                nameRow.add_controller(focusController);

                expanderRow.add_row(nameRow);

                let tzRow = new Adw.ComboRow({
                    title: 'Timezone ID',
                    model: tzModel,
                    enable_search: true,
                    expression: Gtk.PropertyExpression.new(TimezoneItem, null, 'search-key'),
                    factory: tzRowFactory,
                    list_factory: tzListFactory
                });
                if (tzRow.constructor.find_property('search-match-mode')) {
                    tzRow.search_match_mode = Gtk.StringFilterMatchMode.SUBSTRING;
                }
                
                let selectedIndex = timezones.indexOf(clock.timezone);
                if (selectedIndex !== -1) {
                    tzRow.set_selected(selectedIndex);
                }
                
                tzRow.connect('notify::selected-item', () => {
                    let selectedItem = tzRow.get_selected_item();
                    if (selectedItem) {
                        let latestClocks = _loadClocks(settings);
                        let target = latestClocks.find(c => c.id === clock.id);
                        if (target) {
                            target.timezone = selectedItem.name;
                            expanderRow.subtitle = selectedItem.name;
                            _saveClocks(settings, latestClocks);
                        }
                    }
                });
                expanderRow.add_row(tzRow);

                let prefixRow = new Adw.EntryRow({
                    title: 'Timezone Label Prefix',
                    text: clock['label-prefix'] || '',
                    tooltip_text: 'Uses the timezone ID when left blank'
                });
                prefixRow.connect('notify::text', () => {
                    let latestClocks = _loadClocks(settings);
                    let target = latestClocks.find(c => c.id === clock.id);
                    if (target) {
                        target['label-prefix'] = prefixRow.text;
                        _saveClocks(settings, latestClocks);
                    }
                });
                expanderRow.add_row(prefixRow);

                let showLabelRow = new Adw.SwitchRow({
                    title: 'Show Label',
                    subtitle: 'Display the timezone identifier or custom prefix next to the time',
                    active: clock['show-label'] !== false
                });
                showLabelRow.connect('notify::active', () => {
                    let latestClocks = _loadClocks(settings);
                    let target = latestClocks.find(c => c.id === clock.id);
                    if (target) {
                        target['show-label'] = showLabelRow.active;
                        _saveClocks(settings, latestClocks);
                    }
                });
                expanderRow.add_row(showLabelRow);

                let formatIndex = timeFormatOptions.findIndex(option => option.id === clock['time-format']);
                if (formatIndex === -1) formatIndex = 0;

                let formatRow = new Adw.ComboRow({
                    title: 'Time Format',
                    subtitle: 'Choose how the clock is displayed',
                    model: formatModel,
                    selected: formatIndex,
                    factory: formatRowFactory,
                    list_factory: formatListFactory
                });
                formatRow.connect('notify::selected', () => {
                    let idx = formatRow.get_selected();
                    if (idx >= 0 && idx < timeFormatOptions.length) {
                        let latestClocks = _loadClocks(settings);
                        let target = latestClocks.find(c => c.id === clock.id);
                        if (target) {
                            target['time-format'] = timeFormatOptions[idx].id;
                            _saveClocks(settings, latestClocks);
                        }
                    }
                });
                expanderRow.add_row(formatRow);

                let secondsRow = new Adw.SwitchRow({
                    title: 'Show Seconds',
                    subtitle: 'Display seconds for 24-hour, 12-hour, and human-readable formats',
                    active: !!clock['show-seconds']
                });
                secondsRow.connect('notify::active', () => {
                    let latestClocks = _loadClocks(settings);
                    let target = latestClocks.find(c => c.id === clock.id);
                    if (target) {
                        target['show-seconds'] = secondsRow.active;
                        _saveClocks(settings, latestClocks);
                    }
                });
                expanderRow.add_row(secondsRow);

                let internetRow = new Adw.SwitchRow({
                    title: 'Use NIST Time',
                    subtitle: 'Fetch the current time from NIST or HTTP services instead of using the system clock',
                    active: !!clock['use-internet-time']
                });
                internetRow.connect('notify::active', () => {
                    let latestClocks = _loadClocks(settings);
                    let target = latestClocks.find(c => c.id === clock.id);
                    if (target) {
                        target['use-internet-time'] = internetRow.active;
                        _saveClocks(settings, latestClocks);
                    }
                });
                expanderRow.add_row(internetRow);
            });
        };

        addRow.connect('activated', () => {
            let latestClocks = _loadClocks(settings);
            let desiredName = `Clock ${latestClocks.length + 1}`;
            let uniqueName = _getUniqueClockName(latestClocks, null, desiredName);
            
            let newClock = {
                id: Date.now().toString(),
                name: uniqueName,
                timezone: 'UTC',
                'label-prefix': '',
                'show-label': true,
                'time-format': '24h',
                'show-seconds': false,
                'use-internet-time': false
            };
            latestClocks.push(newClock);
            _saveClocks(settings, latestClocks);
            rebuildUI();
        });

        rebuildUI();

        let detailsPage = new Adw.PreferencesPage({
            title: 'About',
            icon_name: 'help-about-symbolic'
        });
        window.add(detailsPage);

        // Group 1: General Info
        let infoGroup = new Adw.PreferencesGroup({
            title: 'Extension Details',
            description: this.metadata.name || 'Custom Time'
        });
        detailsPage.add(infoGroup);

        infoGroup.add(new Adw.ActionRow({
            title: 'Version',
            subtitle: this.metadata.version || '1.2.0'
        }));

        infoGroup.add(new Adw.ActionRow({
            title: 'Author',
            subtitle: 'Developer'
        }));

        let websiteRow = new Adw.ActionRow({
            title: 'Website',
            subtitle: this.metadata.url || 'https://github.com/example/custom_time',
            activatable: true
        });
        websiteRow.add_suffix(new Gtk.Image({
            icon_name: 'window-new-symbolic',
            valign: Gtk.Align.CENTER
        }));
        websiteRow.connect('activated', () => {
            let url = this.metadata.url || 'https://github.com/example/custom_time';
            try {
                Gio.AppInfo.launch_default_for_uri(url, null);
            } catch (err) {
                console.error(`Failed to launch URI "${url}":`, err);
            }
        });
        infoGroup.add(websiteRow);

        // Group 2: Technical Info
        let techGroup = new Adw.PreferencesGroup({
            title: 'Technical Information'
        });
        detailsPage.add(techGroup);

        techGroup.add(new Adw.ActionRow({
            title: 'Unique Identifier (UUID)',
            subtitle: this.metadata.uuid || 'custom-time@example.com'
        }));

        techGroup.add(new Adw.ActionRow({
            title: 'GSettings Schema',
            subtitle: this.metadata['settings-schema'] || 'org.gnome.shell.extensions.custom-time'
        }));

        let shellVersions = this.metadata['shell-version'] ? this.metadata['shell-version'].join(', ') : '45, 46, 47, 48, 49, 50, 51';
        techGroup.add(new Adw.ActionRow({
            title: 'Supported GNOME Shell Versions',
            subtitle: shellVersions
        }));

        // Description group
        let descGroup = new Adw.PreferencesGroup({
            title: 'Description',
            description: this.metadata.description || 'A GNOME Shell extension that displays a custom secondary time next to the system clock.'
        });
        detailsPage.add(descGroup);
    }
}
