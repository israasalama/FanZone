# syntax=docker/dockerfile:1
FROM maven:3.9-eclipse-temurin-21 AS build
WORKDIR /workspace
COPY pom.xml .
COPY services/ services/
RUN --mount=type=cache,target=/root/.m2,sharing=locked mvn --batch-mode --no-transfer-progress package

FROM eclipse-temurin:21-jre-alpine AS runtime
WORKDIR /opt/fanzone
USER 10001:10001
EXPOSE 8080
ENTRYPOINT ["java", "-cp", "/opt/fanzone/service.jar"]

FROM runtime AS account
COPY --from=build /workspace/services/account/target/account.jar /opt/fanzone/service.jar
CMD ["eg.fanzone.account.AccountService"]

FROM runtime AS booking
COPY --from=build /workspace/services/booking/target/booking.jar /opt/fanzone/service.jar
CMD ["eg.fanzone.booking.BookingService"]

FROM runtime AS payment
COPY --from=build /workspace/services/payment/target/payment.jar /opt/fanzone/service.jar
CMD ["eg.fanzone.payment.PaymentService"]

FROM runtime AS ticketing
COPY --from=build /workspace/services/ticketing/target/ticketing.jar /opt/fanzone/service.jar
CMD ["eg.fanzone.ticketing.TicketingService"]

FROM runtime AS notification
COPY --from=build /workspace/services/notification/target/notification.jar /opt/fanzone/service.jar
CMD ["eg.fanzone.notification.NotificationService"]
