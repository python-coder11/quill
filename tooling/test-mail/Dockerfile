FROM bellsoft/liberica-runtime-container:jre-21-slim-musl

ADD --checksum=sha256:9457fdaf45ded6c87bf84a321a5ced4b4b5e72b1d03686b778df381378afc4c8 --chmod=444 https://repo.maven.apache.org/maven2/com/icegreen/greenmail-standalone/2.1.3/greenmail-standalone-2.1.3.jar /opt/greenmail.jar

USER nobody
EXPOSE 3025 3143
ENTRYPOINT ["java", "-XX:MaxRAMPercentage=50", "-jar", "/opt/greenmail.jar"]
