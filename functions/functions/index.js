
const { initializeApp } = require("firebase-admin/app");
const {
  getFirestore,
  FieldValue
} = require("firebase-admin/firestore");
const {
  onDocumentUpdated
} = require("firebase-functions/v2/firestore");
const { logger } = require("firebase-functions");

initializeApp();

const db = getFirestore();

exports.distribuirEntrega = onDocumentUpdated(
  {
    document: "orders/{orderId}",
    region: "southamerica-east1"
  },
  async (event) => {
    const antes = event.data.before.data();
    const depois = event.data.after.data();

    if (!antes || !depois) return;

    const pedidoRef = event.data.after.ref;
    const orderId = event.params.orderId;

    // Libera o entregador quando o pedido termina.
    const terminou =
      depois.status === "entregue" ||
      depois.status === "cancelado";

    if (terminou && antes.status !== depois.status) {
      await db.runTransaction(async (tx) => {
        const pedidoSnap = await tx.get(pedidoRef);
        if (!pedidoSnap.exists) return;

        const pedido = pedidoSnap.data();
        if (!pedido.assignedCourierId) return;

        const courierRef = db.collection("couriers")
          .doc(pedido.assignedCourierId);

        const courierSnap = await tx.get(courierRef);
        if (!courierSnap.exists) return;

        const courier = courierSnap.data();

        if (courier.currentOrderId === orderId) {
          tx.update(courierRef, {
            currentOrderId: null,
            updatedAt: FieldValue.serverTimestamp()
          });
        }
      });

      logger.info("Liberação verificada", { orderId });
      return;
    }

    // Distribui somente quando o pedido é aceito pela loja.
    if (
      antes.status === "aceito" ||
      depois.status !== "aceito" ||
      depois.assignedCourierId
    ) {
      return;
    }

    await db.runTransaction(async (tx) => {
      const pedidoSnap = await tx.get(pedidoRef);
      if (!pedidoSnap.exists) return;

      const pedido = pedidoSnap.data();

      if (
        pedido.status !== "aceito" ||
        pedido.assignedCourierId
      ) {
        return;
      }

      const consulta = db.collection("couriers")
        .where("approved", "==", true)
        .where("available", "==", true)
        .limit(20);

      const resultado = await tx.get(consulta);
      const candidatos = [];

      // Ler os documentos antes de fazer qualquer gravação.
      for (const doc of resultado.docs) {
        const courierSnap = await tx.get(doc.ref);
        if (!courierSnap.exists) continue;

        const courier = courierSnap.data();

        if (
          courier.approved === true &&
          courier.available === true &&
          courier.currentOrderId == null
        ) {
          candidatos.push({
            ref: doc.ref,
            id: doc.id
          });
        }
      }

      if (candidatos.length === 0) {
        logger.warn("Nenhum entregador disponível", { orderId });
        return;
      }

      const escolhido = candidatos[0];

      tx.update(escolhido.ref, {
        currentOrderId: orderId,
        updatedAt: FieldValue.serverTimestamp()
      });

      tx.update(pedidoRef, {
        assignedCourierId: escolhido.id,
        assignedAt: FieldValue.serverTimestamp()
      });

      logger.info("Entrega atribuída", {
        orderId,
        courierId: escolhido.id
      });
    });
  }
);

