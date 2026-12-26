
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

    // Executa somente quando a loja aceita o pedido.
    if (
      antes.status === "aceito" ||
      depois.status !== "aceito"
    ) {
      return;
    }

    // Não substitui um entregador já atribuído.
    if (depois.assignedCourierId) return;

    const pedidoRef = event.data.after.ref;

    try {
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

        // Busca candidatos aprovados e disponíveis.
        const candidatosQuery = db.collection("couriers")
          .where("approved", "==", true)
          .where("available", "==", true)
          .limit(20);

        const candidatosSnap = await tx.get(candidatosQuery);

        // Todas as leituras acontecem antes das gravações.
        const candidatos = [];

        for (const doc of candidatosSnap.docs) {
          const atual = await tx.get(doc.ref);

          if (!atual.exists) continue;

          const entregador = atual.data();

          if (
            entregador.approved !== true ||
            entregador.available !== true ||
            entregador.currentOrderId
          ) {
            continue;
          }

          candidatos.push({
            ref: doc.ref,
            id: doc.id
          });
        }

        if (candidatos.length === 0) {
          logger.warn("Nenhum entregador disponível", {
            orderId: event.params.orderId
          });
          return;
        }

        // Seleciona o primeiro candidato elegível.
        const escolhido = candidatos[0];

        tx.update(escolhido.ref, {
          currentOrderId: event.params.orderId,
          updatedAt: FieldValue.serverTimestamp()
        });

        tx.update(pedidoRef, {
          assignedCourierId: escolhido.id,
          deliveryStatus: "atribuido",
          assignedAt: FieldValue.serverTimestamp()
        });

        logger.info("Entrega atribuída", {
          orderId: event.params.orderId,
          courierId: escolhido.id
        });
      });
    } catch (error) {
      logger.error("Falha ao distribuir entrega", {
        orderId: event.params.orderId,
        message: error.message
      });

      throw error;
    }
  }
);
