#!/bin/bash

EXT_UUID="custom-time@example.com"
EXT_DIR="$HOME/.local/share/gnome-shell/extensions/$EXT_UUID"

echo "Installing $EXT_UUID..."

# 1. Create the Extension Directory
echo "Creating extension directory at $EXT_DIR..."
mkdir -p "$EXT_DIR"

# 2. Copy the Files
echo "Copying extension files..."
cp -r * "$EXT_DIR/"

# 3. Compile the Schemas
echo "Compiling schemas..."
glib-compile-schemas "$EXT_DIR/schemas/"

# 4. Enable the Extension
echo "Enabling extension..."
gnome-extensions enable "$EXT_UUID"

echo ""
echo "Installation complete!"
echo "Note: If you are on Wayland, you may need to log out and log back in for GNOME Shell to load the new extension."
echo "If you are on X11, press Alt+F2, type 'r', and press Enter to restart GNOME Shell."
