#!/bin/bash

# Compile schemas
echo "Compiling schemas..."
glib-compile-schemas schemas/

# Package the extension
echo "Packaging extension..."
gnome-extensions pack --force --extra-source=prefs.js --schema=schemas/org.gnome.shell.extensions.custom-time.gschema.xml

echo "Done! The extension is packaged as a .zip file and ready for public release on extensions.gnome.org."
