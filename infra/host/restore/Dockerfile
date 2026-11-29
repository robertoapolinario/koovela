# MySQL temporário da restauração de um tenant (spec 002, T076; research R10): o mesmo MySQL do
# banco principal, mais o mysqlbinlog da mesma versão (a imagem oficial só traz o servidor mínimo).
# O mysqlbinlog sai do RPM oficial, conferido pela assinatura (chave da própria imagem) e pelo SHA-256.
FROM mysql@sha256:0f51e63e537a1f176423fa03ef559aabe6fa4372a53160a44bc7e75da7d15364 AS tools
ARG TARGETARCH
RUN set -eu; \
    case "${TARGETARCH:-amd64}" in \
      amd64) arch=x86_64; sum=2f1e8317c557363dd1554b29a9f6d69403802dc623fe72d9995f20f542771bb1 ;; \
      arm64) arch=aarch64; sum=cfa858fe0325311ca7c54644ec1d839498fc2ad2205dbe9ecaecfe113bf83744 ;; \
      *) echo "arquitetura sem suporte: $TARGETARCH" >&2; exit 1 ;; \
    esac; \
    rpm=mysql-community-client-8.4.11-1.el9.$arch.rpm; \
    microdnf -y install cpio >/dev/null; \
    cd /tmp && curl -fsSLO "https://repo.mysql.com/yum/mysql-8.4-community/el/9/$arch/$rpm"; \
    echo "$sum  $rpm" | sha256sum -c -; \
    rpm --import /etc/pki/rpm-gpg/RPM-GPG-KEY-mysql && rpm -K "$rpm" | grep -q 'signatures OK'; \
    rpm2cpio "$rpm" | cpio -idm ./usr/bin/mysqlbinlog

FROM mysql@sha256:0f51e63e537a1f176423fa03ef559aabe6fa4372a53160a44bc7e75da7d15364
COPY --from=tools /tmp/usr/bin/mysqlbinlog /usr/bin/mysqlbinlog
# Sem root (Trivy DS-0002): o entrypoint oficial do MySQL aceita rodar direto como o usuário mysql,
# dono de /var/lib/mysql e /var/run/mysqld na imagem.
USER mysql
