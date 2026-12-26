"""Moves the pointer of an X server, or asks a window to close, as a person does.

    python3 window-events.py <window> move <x> <y>
    python3 window-events.py <window> close
    python3 window-events.py hold

`hold` stays connected until its input ends. Godot asks at its start whether the server knows the name of the close message, and
an X server without a window manager has not heard of it. It also forgets all names when nobody is connected.
"""

import ctypes
import sys
from ctypes import POINTER, byref, c_char_p, c_int, c_long, c_uint, c_ulong, c_void_p


class ClientMessage(ctypes.Structure):
    _fields_ = [
        ("type", c_int),
        ("serial", c_ulong),
        ("send_event", c_int),
        ("display", c_void_p),
        ("window", c_ulong),
        ("message_type", c_ulong),
        ("format", c_int),
        ("data", c_long * 5),
    ]


class Event(ctypes.Union):
    _fields_ = [("client", ClientMessage), ("pad", c_long * 24)]


x11 = ctypes.CDLL("libX11.so.6")
x11.XOpenDisplay.argtypes, x11.XOpenDisplay.restype = [c_char_p], c_void_p
x11.XDefaultRootWindow.argtypes, x11.XDefaultRootWindow.restype = [c_void_p], c_ulong
x11.XInternAtom.argtypes, x11.XInternAtom.restype = [c_void_p, c_char_p, c_int], c_ulong
x11.XWarpPointer.argtypes = [c_void_p, c_ulong, c_ulong, c_int, c_int, c_uint, c_uint, c_int, c_int]
x11.XSendEvent.argtypes = [c_void_p, c_ulong, c_int, c_long, POINTER(Event)]
x11.XCloseDisplay.argtypes = [c_void_p]

display = x11.XOpenDisplay(None)
if not display:
    sys.exit("No X server at DISPLAY")
delete_window = x11.XInternAtom(display, b"WM_DELETE_WINDOW", 0)
window, action, *numbers = sys.argv[1:] if len(sys.argv) > 2 else [0, *sys.argv[1:]]
if action == "hold":
    print("ready", flush=True)
    sys.stdin.read()
elif action == "move":
    x, y = map(int, numbers)
    x11.XWarpPointer(display, 0, x11.XDefaultRootWindow(display), 0, 0, 0, 0, x, y)
elif action == "close":
    # What the close button of a window manager sends.
    event = Event()
    event.client.type = 33  # ClientMessage
    event.client.window = int(window)
    event.client.message_type = x11.XInternAtom(display, b"WM_PROTOCOLS", 0)
    event.client.format = 32
    event.client.data[0] = delete_window
    x11.XSendEvent(display, int(window), 0, 0, byref(event))
else:
    sys.exit(f"Unknown action {action}")
x11.XCloseDisplay(display)
