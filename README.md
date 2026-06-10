# Custom Time GNOME Shell Extension

A GNOME Shell extension that displays a custom secondary time next to the system clock. It supports tracking local timezones as well as fetching synchronized internet time.

## Release Package

This repository is packaged for distribution with GNOME Shell's extension tooling. The release archive should include the extension sources and the compiled schema, and it should be installed through the GNOME Extensions app or `gnome-extensions install`.

## Installation from Source

Follow these steps to manually install the extension from the source code.

### 1. Create the Extension Directory
```bash
mkdir -p ~/.local/share/gnome-shell/extensions/custom-time@example.com
```

### 2. Copy the Files
Copy the contents of this repository into the newly created directory:
```bash
cp -r * ~/.local/share/gnome-shell/extensions/custom-time@example.com/
```

### 3. Compile the Schemas
The extension uses a settings schema which must be compiled for it to work:
```bash
glib-compile-schemas ~/.local/share/gnome-shell/extensions/custom-time@example.com/schemas/
```

### 4. Enable the Extension
Finally, enable the extension using the `gnome-extensions` command:
```bash
gnome-extensions enable custom-time@example.com
```

> **Note on Restarting GNOME Shell:**
> After installing or updating an extension, you usually need to reload GNOME Shell:
> - **X11:** Press `Alt` + `F2`, type `r`, and hit `Enter`.
> - **Wayland:** You must log out and log back in (there is no direct reload command for security reasons).

## How to Package (Compile) the Extension

If you want to create a portable `.zip` file for distribution or installation through the GNOME Extensions app, run the following command in the root of the project:

```bash
gnome-extensions pack --force --extra-source=prefs.js --schema=schemas/org.gnome.shell.extensions.custom-time.gschema.xml
```

This will generate a file named `custom-time@example.com.shell-extension.zip`.

You can install this zip directly using:
```bash
gnome-extensions install -f custom-time@example.com.shell-extension.zip
```

Before packaging a public release, make sure the schema is regenerated so the compiled output matches the XML source:

```bash
glib-compile-schemas schemas/
```

## Uninstallation

To completely remove the extension from your system, run:

```bash
# Disable the extension first
gnome-extensions disable custom-time@example.com

# Uninstall and remove the files
gnome-extensions uninstall custom-time@example.com
```
