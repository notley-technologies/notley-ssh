# Throwaway OpenSSH server for the end-to-end test (src-tauri/src/ssh.rs, mod e2e).
FROM alpine:3.24
RUN apk add --no-cache openssh openssh-sftp-server bash \
 && ssh-keygen -A \
 && adduser -D -s /bin/bash tester \
 && echo 'tester:tester-pass' | chpasswd \
 && printf '%s\n' \
    'PasswordAuthentication yes' \
    'KbdInteractiveAuthentication yes' \
    'AllowTcpForwarding yes' \
    'PermitTTY yes' \
    'Subsystem sftp internal-sftp' > /etc/ssh/sshd_config.d/test.conf
EXPOSE 22
CMD ["/usr/sbin/sshd", "-D", "-e"]
