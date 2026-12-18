# A "tracked host" for the sub-Sump smoke test (subsump.test.ts, design
# hierarchical-sumps.md section 10, "Real hosts"): sshd with the Docker CLI
# and its compose plugin, run with the host's network and Docker socket, so a
# parent Sump reaching it over SSH drives the real Docker host, and the ports
# a child publishes on 127.0.0.1 are the host's loopback.
#
# Key-only login for root; the test puts the parent's public key into
# /root/.ssh/authorized_keys with `docker exec`. The port is the command's
# argument (`-p <port>`). TCP forwarding is on, as on an ordinary host: the
# parent reaches its child through a forward (br-FED-000002).
FROM docker:29-cli

RUN apk add --no-cache openssh-server \
    && ssh-keygen -A \
    && install -d -m 0700 /root/.ssh \
    && touch /root/.ssh/authorized_keys \
    && chmod 0600 /root/.ssh/authorized_keys \
    # A non-login SSH command's PATH may leave /usr/local/bin out.
    && ln -s /usr/local/bin/docker /usr/bin/docker \
    && printf '%s\n' \
        'ListenAddress 0.0.0.0' \
        'PermitRootLogin prohibit-password' \
        'PubkeyAuthentication yes' \
        'PasswordAuthentication no' \
        'KbdInteractiveAuthentication no' \
        'AuthorizedKeysFile .ssh/authorized_keys' \
        'AllowTcpForwarding yes' \
        'Subsystem sftp internal-sftp' \
        > /etc/ssh/sshd_config

ENTRYPOINT ["/usr/sbin/sshd", "-D", "-e"]
CMD ["-p", "2222"]
