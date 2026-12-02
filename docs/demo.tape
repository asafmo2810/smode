# Run from the repository root: vhs docs/demo.tape
# The sibling script replays demo fixtures without reading or writing client configs.
Output docs/demo.gif
Output docs/demo.mp4

Set Shell "bash"
Set Theme "Dracula"
Set Width 1920
Set Height 1080
Set FontSize 40
Set Padding 80
Set Framerate 10
Set TypingSpeed 20ms
Set CursorBlink false

# 1. Discover five servers in three project configs.
Hide
Type "source docs/demo.sh && demo_scene 'Discover MCP servers'"
Enter
Sleep 300ms
Show
Type "npx smode scan"
Enter
Sleep 4s

# 2. Preview the changes and enable the gateway.
Hide
Type "demo_scene 'Preview and enable'"
Enter
Sleep 300ms
Show
Type "npx smode enable --dry-run"
Enter
Sleep 4s
Type "npx smode enable"
Enter
Sleep 3s

# 3. Show the reported live benchmark comparison.
Hide
Type "demo_scene 'Live blind agent benchmark' && demo_benchmark"
Enter
Sleep 300ms
Show
Sleep 4s

# 4. Restore the original server entries.
Hide
Type "demo_scene 'Restore original MCP servers'"
Enter
Sleep 300ms
Show
Type "npx smode disable"
Enter
Sleep 3s
