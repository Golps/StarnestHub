"""Look for the simulated hub the way Apple Home does: ask the network for HomeKit bridges."""
import socket
import struct
import sys

QUESTION = b"\x04_hap\x04_tcp\x05local\x00" + struct.pack("!HH", 12, 0x8001)

with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as query:
    query.setsockopt(socket.IPPROTO_IP, socket.IP_MULTICAST_IF, socket.inet_aton("10.77.0.1"))
    query.settimeout(2)
    query.sendto(struct.pack("!6H", 1, 0, 1, 0, 0, 0) + QUESTION, ("224.0.0.251", 5353))
    try:
        while True:
            reply, (address, _) = query.recvfrom(9000)
            answers = struct.unpack("!H", reply[6:8])[0]
            if address == "10.77.0.2" and answers and b"\x04_hap" in reply:
                sys.exit(0)
    except TimeoutError:
        sys.exit(1)
