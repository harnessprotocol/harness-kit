package com.example.orders;

import java.math.BigDecimal;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.kafka.annotation.KafkaListener;

public class OrderConsumer {
    private final JdbcTemplate jdbc;

    public OrderConsumer(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    @KafkaListener(topics = "orders.created")
    public void onOrder(OrderEvent event) {
        BigDecimal dollars = BigDecimal.valueOf(event.getGrossCents(), 2);
        jdbc.update(
            "INSERT INTO staging.orders (order_id, order_date, total_amount) VALUES (?, ?, ?)",
            event.getOrderId(), event.getOrderDate(), dollars);
    }
}
